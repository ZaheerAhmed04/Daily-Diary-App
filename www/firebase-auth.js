// Firebase Authentication (Google Sign-In) module for Daily Diary.
// Uses the Firebase modular Web SDK v13 via CDN (no bundler or npm dependency).
// Keeps auth state strictly managed by Firebase (onAuthStateChanged); never stores
// fake sessions or uses the manually entered diary name as user identity.

const FIREBASE_SDK_VERSION = "13.5.1";
const FIREBASE_APP_URL = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-app.js`;
const FIREBASE_AUTH_URL = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-auth.js`;

const REQUIRED_CONFIG_KEYS = [
  "apiKey",
  "authDomain",
  "projectId",
  "appId"
];

let initPromise = null;
let firebaseModules = null;
let authInstance = null;
let authListenerBound = false;
let authReadyResolved = false;
let resolveAuthReady = null;
const authReadyPromise = new Promise((resolve) => {
  resolveAuthReady = resolve;
});
let signInInFlight = false;
let currentAuthProfile = null;
const authSubscribers = new Set();

function getAuthUI() {
  return window.DailyDiaryAuthUI || null;
}

function notifyUser(message) {
  const ui = getAuthUI();
  if (ui && typeof ui.showNotice === "function") {
    ui.showNotice(message);
  }
}

function setBusy(busy) {
  const ui = getAuthUI();
  if (ui && typeof ui.setBusy === "function") {
    ui.setBusy(Boolean(busy));
  }
}

function getFirebaseConfig() {
  const raw = window.DAILY_DIARY_FIREBASE_CONFIG;
  if (!raw || typeof raw !== "object") return null;
  const cleaned = {
    apiKey: String(raw.apiKey || "").trim(),
    authDomain: String(raw.authDomain || "").trim(),
    projectId: String(raw.projectId || "").trim(),
    storageBucket: String(raw.storageBucket || "").trim(),
    messagingSenderId: String(raw.messagingSenderId || "").trim(),
    appId: String(raw.appId || "").trim()
  };
  if (raw.measurementId) {
    cleaned.measurementId = String(raw.measurementId).trim();
  }
  return cleaned;
}

function isConfigComplete(config) {
  if (!config) return false;
  return REQUIRED_CONFIG_KEYS.every((key) => Boolean(config[key]));
}

function isNativeAndroid() {
  const cap = window.Capacitor;
  if (!cap || typeof cap.isNativePlatform !== "function") return false;
  if (!cap.isNativePlatform()) return false;
  if (typeof cap.getPlatform === "function") return cap.getPlatform() === "android";
  return true;
}

function getNativeFirebaseAuthPlugin() {
  const plugins = window.Capacitor && window.Capacitor.Plugins;
  return plugins && plugins.FirebaseAuthentication ? plugins.FirebaseAuthentication : null;
}

function sanitizeDisplayName(value) {
  if (typeof value !== "string") return "";
  const cleaned = value.trim().replace(/\s+/g, " ").slice(0, 80).trim();
  if (!cleaned) return "";
  if (/\S+@\S+\.\S+/.test(cleaned)) return "";
  if (/^\+?[\d\s().-]{7,20}$/.test(cleaned)) return "";
  return cleaned;
}

function sanitizePhotoUrl(value) {
  if (typeof value !== "string") return "";
  const url = value.trim();
  if (!url || url.length > 1000) return "";
  if (!/^https:\/\/[^\s"'<>\\\/?#]+(?:[\/?#][^\s"'<>\\]*)?$/i.test(url)) return "";
  const rest = url.slice(8);
  const authorityEnd = rest.search(/[\/?#]/);
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
  if (!authority || authority.indexOf("@") >= 0) return "";
  return url;
}

function getGoogleProviderInfo(firebaseUser) {
  if (!firebaseUser || !Array.isArray(firebaseUser.providerData)) return null;
  return (
    firebaseUser.providerData.find((entry) => entry && entry.providerId === "google.com") ||
    null
  );
}

function extractUserProfile(firebaseUser, nativeUser = null) {
  if (!firebaseUser) return null;
  const googleProvider = getGoogleProviderInfo(firebaseUser);
  const displayName =
    sanitizeDisplayName(String(firebaseUser.displayName || "")) ||
    sanitizeDisplayName(String((googleProvider && googleProvider.displayName) || "")) ||
    sanitizeDisplayName(String((nativeUser && nativeUser.displayName) || ""));
  const photoURL =
    sanitizePhotoUrl(String(firebaseUser.photoURL || "")) ||
    sanitizePhotoUrl(String((googleProvider && googleProvider.photoURL) || "")) ||
    sanitizePhotoUrl(String((nativeUser && (nativeUser.photoUrl || nativeUser.photoURL)) || ""));
  return {
    uid: String(firebaseUser.uid || ""),
    displayName,
    email: firebaseUser.email ? String(firebaseUser.email) : "",
    emailVerified: Boolean(firebaseUser.emailVerified),
    photoURL
  };
}

function emitAuthState(profile) {
  currentAuthProfile = profile;
  const ui = getAuthUI();
  if (ui && typeof ui.setUser === "function") {
    ui.setUser(profile);
  }
  authSubscribers.forEach((callback) => {
    try {
      callback(profile);
    } catch (error) {
      console.error("Auth subscriber error:", error);
    }
  });
}

function describeAuthError(error) {
  const code = error && error.code ? String(error.code) : "";
  const message = error && error.message ? String(error.message) : "";

  if (
    code === "auth/popup-closed-by-user" ||
    code === "12501" ||
    /cancel|GetCredentialCancellationException/i.test(message)
  ) {
    return "Sign-in was cancelled.";
  }
  if (code === "auth/cancelled-popup-request") {
    return "";
  }
  if (/NoCredentialException|no credentials available/i.test(message) || /NoCredentialException/i.test(code)) {
    return "No Google account was found on this device. Please add a Google account and try again.";
  }
  if (code === "10" || /DEVELOPER_ERROR|\bApiException:\s*10\b/i.test(message) || /DEVELOPER_ERROR/i.test(code)) {
    return "Google Sign-In is not properly configured for this Android app (check SHA-1 and google-services.json).";
  }
  if (code === "auth/popup-blocked") {
    return "Pop-up was blocked by your browser. Please allow pop-ups and try again.";
  }
  if (code === "auth/unauthorized-domain") {
    return "This domain is not authorized in Firebase Authentication settings.";
  }
  if (code === "auth/operation-not-allowed") {
    return "Google Sign-In is not enabled in your Firebase project.";
  }
  if (code === "auth/network-request-failed") {
    return "Network error during sign-in. Check your connection and try again.";
  }
  if (code === "auth/account-exists-with-different-credential") {
    return "An account already exists with this email using a different sign-in method.";
  }
  if (code === "auth/invalid-api-key") {
    return "Invalid Firebase API key. Please verify www/firebase-config.js.";
  }
  if (code === "auth/user-disabled") {
    return "This account has been disabled.";
  }
  return "Google Sign-In failed. Please try again.";
}

async function ensureFirebaseInitialized() {
  if (authInstance && firebaseModules) {
    return { auth: authInstance, ...firebaseModules };
  }
  if (initPromise) return initPromise;

  const config = getFirebaseConfig();
  if (!isConfigComplete(config)) {
    return null;
  }

  initPromise = (async () => {
    const [appMod, authMod] = await Promise.all([
      import(FIREBASE_APP_URL),
      import(FIREBASE_AUTH_URL)
    ]);

    // Prevent duplicate Firebase initialization across reloads or re-imports.
    const app = appMod.getApps().length > 0 ? appMod.getApp() : appMod.initializeApp(config);
    const auth = authMod.getAuth(app);

    try {
      await authMod.setPersistence(auth, authMod.browserLocalPersistence);
    } catch (error) {
      console.warn("Could not set Firebase local persistence:", error);
    }

    firebaseModules = { appMod, authMod, app };
    authInstance = auth;

    if (!authListenerBound) {
      authListenerBound = true;
      authMod.onAuthStateChanged(auth, (firebaseUser) => {
        if (!authReadyResolved) {
          authReadyResolved = true;
          resolveAuthReady();
        }
        emitAuthState(extractUserProfile(firebaseUser));
      });
    }

    // Complete any pending redirect sign-in on web.
    if (!isNativeAndroid()) {
      try {
        const redirectResult = await authMod.getRedirectResult(auth);
        if (redirectResult && redirectResult.user) {
          emitAuthState(extractUserProfile(redirectResult.user));
          notifyUser("Signed in with Google.");
        }
      } catch (error) {
        const text = describeAuthError(error);
        if (text) notifyUser(text);
      }
    }

    return { auth, appMod, authMod, app };
  })().catch((error) => {
    initPromise = null;
    throw error;
  });

  return initPromise;
}

async function signInWithGoogle() {
  if (signInInFlight) return null;

  const config = getFirebaseConfig();
  if (!isConfigComplete(config)) {
    notifyUser("Firebase is not configured yet. Add your Firebase config to www/firebase-config.js.");
    return null;
  }

  signInInFlight = true;
  setBusy(true);

  try {
    const ready = await ensureFirebaseInitialized();
    if (!ready) {
      notifyUser("Firebase is not configured yet. Add your Firebase config to www/firebase-config.js.");
      return null;
    }

    const { auth, authMod } = ready;

    // On Capacitor Android, Google blocks OAuth inside embedded WebViews.
    // Use the native Capacitor Firebase Authentication plugin when available.
    if (isNativeAndroid()) {
      const nativeAuth = getNativeFirebaseAuthPlugin();
      if (!nativeAuth || typeof nativeAuth.signInWithGoogle !== "function") {
        notifyUser("Native Google Sign-In plugin is required for the Android app. See setup instructions.");
        return null;
      }
      const nativeResult = await nativeAuth.signInWithGoogle({ skipNativeAuth: true });
      const idToken = nativeResult && nativeResult.credential && nativeResult.credential.idToken;
      if (!idToken) {
        notifyUser("Sign-in was cancelled.");
        return null;
      }
      const credential = authMod.GoogleAuthProvider.credential(idToken);
      const userCredential = await authMod.signInWithCredential(auth, credential);
      const profile = extractUserProfile(userCredential.user, nativeResult && nativeResult.user);
      emitAuthState(profile);
      notifyUser("Signed in with Google.");
      return profile;
    }

    const provider = new authMod.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });

    try {
      const userCredential = await authMod.signInWithPopup(auth, provider);
      const profile = extractUserProfile(userCredential.user);
      emitAuthState(profile);
      notifyUser("Signed in with Google.");
      return profile;
    } catch (popupError) {
      if (popupError && popupError.code === "auth/popup-blocked") {
        await authMod.signInWithRedirect(auth, provider);
        return null;
      }
      throw popupError;
    }
  } catch (error) {
    console.error("Google Sign-In error:", error);
    const text = describeAuthError(error);
    if (text) notifyUser(text);
    return null;
  } finally {
    signInInFlight = false;
    setBusy(false);
  }
}

async function signOutUser() {
  try {
    const ui = getAuthUI();
    if (ui && typeof ui.closeMenu === "function") {
      ui.closeMenu();
    }

    if (isNativeAndroid()) {
      const nativeAuth = getNativeFirebaseAuthPlugin();
      if (nativeAuth && typeof nativeAuth.signOut === "function") {
        await nativeAuth.signOut().catch(() => {});
      }
    }

    if (authInstance && firebaseModules) {
      await firebaseModules.authMod.signOut(authInstance);
    }

    emitAuthState(null);
    notifyUser("Signed out.");
  } catch (error) {
    console.error("Sign-out error:", error);
    notifyUser("Could not sign out. Please try again.");
  }
}

async function getIdToken(forceRefresh = false) {
  const ready = await ensureFirebaseInitialized();
  if (!ready) {
    const error = new Error("Firebase is not configured yet.");
    error.code = "auth/not-configured";
    throw error;
  }
  if (!authReadyResolved) {
    await authReadyPromise;
  }
  if (!authInstance || !authInstance.currentUser) {
    const error = new Error("Please sign in with Google to continue.");
    error.code = "auth/not-signed-in";
    throw error;
  }
  return authInstance.currentUser.getIdToken(Boolean(forceRefresh));
}

function registerUIHandlers() {
  const ui = getAuthUI();
  if (!ui) return;
  ui.onSignInRequest = signInWithGoogle;
  ui.onSignOutRequest = signOutUser;
}

window.DailyDiaryAuth = {
  isConfigured: () => isConfigComplete(getFirebaseConfig()),
  getCurrentUser: () => (authInstance ? authInstance.currentUser : null),
  getUserProfile: () => (currentAuthProfile ? { ...currentAuthProfile } : null),
  getUid: () => (currentAuthProfile ? currentAuthProfile.uid : ""),
  getIdToken,
  signInWithGoogle,
  signOut: signOutUser,
  onAuthStateChanged(callback) {
    if (typeof callback !== "function") return () => {};
    authSubscribers.add(callback);
    callback(currentAuthProfile);
    return () => authSubscribers.delete(callback);
  }
};

registerUIHandlers();

if (isConfigComplete(getFirebaseConfig())) {
  ensureFirebaseInitialized().catch((error) => {
    console.error("Firebase initialization failed:", error);
    notifyUser("Could not initialize Firebase Authentication.");
  });
}
