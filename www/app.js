(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const API_URL = window.DAILY_DIARY_API_URL;
  const TOKEN_KEY = "dailyDiarySession";
  const GUEST_TOKEN_KEY = "dailyDiaryGuestSession";
  const THEME_KEY = "dailyDiaryTheme";
  const PRAYERS = ["Fajr", "Zuhr", "Asr", "Maghrib", "Isha"];
  const BASE_TASKS = [
    { id: "quran", title: "Read Quran" },
    { id: "lecture", title: "Listen to a lecture" }
  ];
  const state = {
    token: localStorage.getItem(TOKEN_KEY) || "",
    guestToken: localStorage.getItem(GUEST_TOKEN_KEY) || "",
    guestMode: true,
    profile: null,
    entries: [],
    currentEntryId: "",
    customTasks: [],
    leaderboard: [],
    toastTimer: 0
  };

  const localDate = (date = new Date()) => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  };
  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[char]));
  const asDate = (value) => new Date(`${value}T00:00:00`);
  const daysBetween = (start, end) => Math.round((asDate(end) - asDate(start)) / 86400000);
  const taskStats = (entries) => {
    let completed = 0;
    let total = 0;
    entries.forEach((entry) => (entry.tasks || []).forEach((task) => {
      total++;
      if (task.completed) completed++;
    }));
    return { completed, total, pending: total - completed, percent: total ? Math.round(completed / total * 100) : 0 };
  };
  const sortedEntries = (entries = state.entries) => [...entries].sort((a, b) => b.date.localeCompare(a.date));
  const periodEntries = (range) => {
    const now = new Date();
    const today = localDate(now);
    if (range === "today") return state.entries.filter((entry) => entry.date === today);
    if (range === "week" || range === "30") {
      const start = new Date(now);
      start.setDate(start.getDate() - (range === "week" ? 6 : 29));
      return state.entries.filter((entry) => entry.date >= localDate(start) && entry.date <= today);
    }
    if (range === "month") {
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      return state.entries.filter((entry) => entry.date >= localDate(start) && entry.date <= today);
    }
    if (range !== "custom") return [];
    const from = $("rangeFrom").value;
    const to = $("rangeTo").value;
    if (!from || !to || from > to) return [];
    return state.entries.filter((entry) => entry.date >= from && entry.date <= to);
  };
  const average = (values) => {
    const valid = values.filter((value) => Number.isFinite(value) && value >= 0);
    return valid.length ? valid.reduce((sum, value) => sum + value, 0) / valid.length : null;
  };
  const minutesLabel = (value) => {
    if (value === null || value === undefined) return "—";
    const minutes = Math.round(value);
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  };
  const dateLabel = (date) => date ? asDate(date).toLocaleDateString(undefined, {
    year: "numeric", month: "short", day: "numeric"
  }) : "—";
  const toast = (message, kind = "info") => {
    const node = $("toast");
    node.textContent = message;
    node.className = `toast show ${kind}`;
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => { node.className = "toast"; }, 4000);
  };

  async function api(action, values = {}) {
    if (!API_URL) throw new Error("The Google Apps Script Web App URL is missing from config.js.");
    let response;
    try {
      response = await fetch(API_URL, {
        method: "POST",
        // text/plain keeps the request CORS-simple for Apps Script Web Apps,
        // which do not provide a configurable OPTIONS preflight handler.
        headers: { "content-type": "text/plain;charset=UTF-8" },
        cache: "no-store",
        body: JSON.stringify({ action, token: state.token, guestToken: state.guestToken, ...values })
      });
    } catch {
      throw new Error("Could not reach the diary service. Check your connection and try again.");
    }
    let result;
    try {
      const responseText = await response.text();
      result = JSON.parse(responseText);
    } catch {
      throw new Error("Google Apps Script did not return JSON. Check that the current Web App deployment is accessible to the app and returns a JSON ContentService response.");
    }
    if (!response.ok || !result.ok) {
      const message = result.error || "The request could not be completed.";
      if (/session has expired|account is not available/i.test(message)) signOut(false);
      throw new Error(message);
    }
    return result.data;
  }

  function showAuth() {
    $("authScreen").hidden = false;
    $("appShell").hidden = true;
  }

  function showApp() {
    $("authScreen").hidden = true;
    $("appShell").hidden = false;
    $("userName").textContent = state.profile.fullName;
    $("userAvatar").textContent = initials(state.profile.fullName);
    $("userNameWelcome").textContent = state.profile.fullName;
    $("profileName").textContent = state.profile.fullName;
    $("profileEmail").textContent = state.profile.email;
    $("profileId").textContent = state.profile.userId;
    $("leaderboardOptIn").checked = state.profile.leaderboardOptIn;
    $("leaderboardOptInSettings").checked = state.profile.leaderboardOptIn;
  }

  function initials(name) {
    return String(name || "").trim().split(/\s+/).slice(0, 2).map((part) => part[0] || "").join("").toUpperCase();
  }

  function showAuthForm(name) {
    ["loginForm", "registerForm", "resetForm"].forEach((id) => { $(id).hidden = id !== name; });
    const login = name === "loginForm";
    $("showLogin").classList.toggle("active", login);
    $("showRegister").classList.toggle("active", name === "registerForm");
    $("showLogin").setAttribute("aria-selected", String(login));
    $("showRegister").setAttribute("aria-selected", String(name === "registerForm"));
    $("showLogin").closest(".auth-tabs").hidden = name === "resetForm";
  }

  async function enterAccount(result, welcome = true) {
    state.token = result.token;
    state.profile = result.profile;
    localStorage.setItem(TOKEN_KEY, state.token);
    showApp();
    await refreshAccount();
    navigate("overview");
    toast(welcome ? `Welcome, ${state.profile.fullName}.` : "You are signed in.", "success");
  }

  async function login(event) {
    event.preventDefault();
    const button = $("loginButton");
    button.disabled = true;
    try {
      const result = await api("login", { email: $("loginEmail").value.trim(), password: $("loginPassword").value });
      await enterAccount(result, false);
    } catch (error) {
      toast(error.message, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function register(event) {
    event.preventDefault();
    const password = $("registerPassword").value;
    if (password !== $("confirmPassword").value) return toast("The passwords do not match.", "error");
    const button = $("registerButton");
    button.disabled = true;
    try {
      const result = await api("register", {
        fullName: $("registerName").value.trim(),
        email: $("registerEmail").value.trim(),
        password
      });
      $("registerForm").reset();
      await enterAccount(result);
    } catch (error) {
      toast(error.message, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function requestPasswordReset() {
    const button = $("requestResetButton");
    button.disabled = true;
    try {
      await api("requestPasswordReset", { email: $("resetEmail").value.trim() });
      toast("If an account exists for this email, a reset code has been sent.", "success");
    } catch (error) { toast(error.message, "error"); }
    finally { button.disabled = false; }
  }

  async function resetPassword(event) {
    event.preventDefault();
    const password = $("resetPassword").value;
    if (password !== $("resetConfirmPassword").value) return toast("The passwords do not match.", "error");
    const button = $("resetButton");
    button.disabled = true;
    try {
      const result = await api("resetPassword", { email: $("resetEmail").value.trim(), code: $("resetCode").value.trim(), password });
      $("resetForm").reset();
      await enterAccount(result, false);
    } catch (error) { toast(error.message, "error"); }
    finally { button.disabled = false; }
  }

  function signOut(showNotice = true) {
    const revokeRequest = state.token ? api("logout").catch((error) => {
      toast(`Signed out on this device, but the server session could not be revoked: ${error.message}`, "error");
    }) : Promise.resolve();
    state.token = "";
    state.profile = null;
    state.entries = [];
    state.currentEntryId = "";
    localStorage.removeItem(TOKEN_KEY);
    showAuth();
    if (showNotice) toast("You have been signed out.", "success");
    return revokeRequest;
  }

  async function resumeSession() {
    if (!state.token) {
      showAuth();
      return;
    }
    $("authScreen").hidden = true;
    $("sessionLoading").hidden = false;
    try {
      const profile = await api("getProfile");
      state.profile = profile.profile;
      showApp();
      await refreshAccount();
      navigate("overview");
    } catch (error) {
      signOut(false);
      if (!/session has expired|account is not available/i.test(error.message)) toast(error.message, "error");
    } finally {
      $("sessionLoading").hidden = true;
    }
  }

  async function refreshAccount() {
    const result = await api("getEntries");
    state.entries = result.entries || [];
    renderOverview();
    renderHistory();
    renderInsights();
  }

  function navigate(page) {
    document.querySelectorAll("[data-page]").forEach((button) => {
      button.classList.toggle("active", button.dataset.page === page);
    });
    document.querySelectorAll(".page").forEach((section) => {
      section.hidden = section.id !== `page-${page}`;
    });
    $("pageTitle").textContent = ({
      overview: "Overview",
      diary: state.currentEntryId ? "Edit diary" : "Create a diary entry",
      history: "Diary history",
      insights: "Personal insights",
      leaderboard: "Leaderboard",
      settings: "Account settings"
    })[page] || "Daily Diary";
    if (page === "diary") renderTaskInputs();
    if (page === "leaderboard") loadLeaderboard();
    if (page === "overview") renderOverview();
  }

  function lastDays(days) {
    const start = new Date();
    start.setDate(start.getDate() - (days - 1));
    const from = localDate(start);
    const today = localDate();
    return state.entries.filter((entry) => entry.date >= from && entry.date <= today);
  }

  function renderOverview() {
    if (!state.profile) return;
    const today = localDate();
    const todayEntry = state.entries.find((entry) => entry.date === today);
    const allStats = taskStats(state.entries);
    const dailyStats = taskStats(todayEntry ? [todayEntry] : []);
    const weekStats = taskStats(lastDays(7));
    const monthStats = taskStats(lastDays(30));
    const score = allStats.total ? Math.round(allStats.percent * 0.75 + Math.min(state.entries.length / 30, 1) * 25) : 0;
    $("todayLabel").textContent = new Date().toLocaleDateString(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" });
    $("totalEntries").textContent = state.entries.length;
    $("completedTasks").textContent = allStats.completed;
    $("pendingTasks").textContent = allStats.pending;
    $("productivityScore").textContent = `${score}`;
    $("todayPercent").textContent = `${dailyStats.percent}%`;
    $("todayProgress").style.width = `${dailyStats.percent}%`;
    $("weekPercent").textContent = `${weekStats.percent}%`;
    $("weekProgress").style.width = `${weekStats.percent}%`;
    $("monthPercent").textContent = `${monthStats.percent}%`;
    $("monthProgress").style.width = `${monthStats.percent}%`;
    $("dashboardSummary").textContent = state.entries.length
      ? `You have logged ${state.entries.length} ${state.entries.length === 1 ? "day" : "days"}. Your overall task completion is ${allStats.percent}%.`
      : "Start with a diary entry today. Your personal summaries will appear here as you go.";
    $("todayEntryAction").textContent = todayEntry ? "Edit today's diary" : "Create today's diary";
    $("todayEntryStatus").textContent = todayEntry ? "Today's entry is saved." : "You have not recorded today yet.";
    $("screenSummary").textContent = minutesLabel(average(state.entries.map((entry) => entry.screenTimeMinutes)));
    $("sleepSummary").textContent = minutesLabel(average(state.entries.map(sleepDuration)));
    const recent = sortedEntries().slice(0, 5);
    $("recentEntries").innerHTML = recent.length
      ? recent.map((entry) => {
        const stats = taskStats([entry]);
        return `<button class="recent-row" data-edit="${escapeHtml(entry.entryId)}"><span><strong>${dateLabel(entry.date)}</strong><small>${stats.completed} of ${stats.total} tasks complete</small></span><span class="badge">${stats.percent}%</span></button>`;
      }).join("")
      : `<div class="empty-state"><span class="empty-icon">✦</span><strong>No entries yet</strong><span>Your first daily check-in will show up here.</span></div>`;
    $("recentEntries").querySelectorAll("[data-edit]").forEach((button) => {
      button.onclick = () => openEntry(button.dataset.edit);
    });
  }

  function sleepDuration(entry) {
    if (!entry.wakeTime || !entry.sleepTime) return null;
    const [wakeHour, wakeMinute] = entry.wakeTime.split(":").map(Number);
    const [sleepHour, sleepMinute] = entry.sleepTime.split(":").map(Number);
    return (wakeHour * 60 + wakeMinute - sleepHour * 60 - sleepMinute + 1440) % 1440;
  }

  function startNewEntry(date = localDate()) {
    state.currentEntryId = "";
    state.customTasks = [];
    $("diaryForm").reset();
    $("entryDate").value = date;
    const entry = state.guestMode ? null : state.entries.find((item) => item.date === date);
    if (entry) {
      state.currentEntryId = entry.entryId;
      $("entryDay").value = entry.day || 1;
      $("screenHours").value = Math.floor(entry.screenTimeMinutes / 60);
      $("screenMinutes").value = entry.screenTimeMinutes % 60;
      $("wakeTime").value = entry.wakeTime || "";
      $("sleepTime").value = entry.sleepTime || "";
      $("activities").value = entry.activities || "";
      $("notes").value = entry.notes || "";
      const base = BASE_TASKS.map((task) => {
        const saved = (entry.tasks || []).find((item) => item.id === task.id);
        return { ...task, completed: Boolean(saved && saved.completed) };
      });
      state.customTasks = (entry.tasks || []).filter((task) => !BASE_TASKS.some((baseTask) => baseTask.id === task.id))
        .map((task) => ({ id: task.id, title: task.title, completed: task.completed }));
      renderTaskInputs(base);
      (entry.prayers || []).forEach((prayer, index) => {
        const status = $(`prayer-${index}`);
        const reason = $(`reason-${index}`);
        if (status) status.value = prayer.status;
        if (reason) reason.value = prayer.reason || "";
        togglePrayerReason(index);
      });
    } else {
      const latest = sortedEntries().find((item) => item.date < date);
      $("entryDay").value = latest ? Number(latest.day || 0) + Math.max(1, daysBetween(latest.date, date)) : 1;
      renderTaskInputs();
      renderPrayerInputs();
    }
    $("entryHeading").textContent = state.currentEntryId ? "Update your daily check-in" : "Create your daily check-in";
    $("saveEntry").textContent = state.currentEntryId ? "Save changes" : "Save diary";
    $("deleteEntry").hidden = !state.currentEntryId;
    $("screenTimeTotal").textContent = `${Number($("screenHours").value || 0) * 60 + Number($("screenMinutes").value || 0)} minutes total`;
    $("sleepDuration").textContent = formatDuration(sleepDuration({ wakeTime: $("wakeTime").value, sleepTime: $("sleepTime").value }));
    navigate("diary");
  }

  function openEntry(entryId) {
    if (state.guestMode) {
      toast("Guest entries are saved as new records and cannot be edited yet.", "info");
      return;
    }
    const entry = state.entries.find((item) => item.entryId === entryId);
    if (entry) startNewEntry(entry.date);
  }

  function renderPrayerInputs() {
    $("prayerInputs").innerHTML = PRAYERS.map((name, index) => `
      <div class="prayer-row">
        <label for="prayer-${index}">${name}</label>
        <select id="prayer-${index}" data-prayer="${index}">
          <option value="" selected disabled>Choose status</option>
          <option value="Jamaat">In congregation</option>
          <option value="Alone">Alone</option>
          <option value="Not prayed">Not performed</option>
        </select>
        <input id="reason-${index}" class="reason-input" maxlength="500" placeholder="Reason required when not performed in congregation">
      </div>`).join("");
    PRAYERS.forEach((_, index) => {
      $(`prayer-${index}`).onchange = () => togglePrayerReason(index);
      togglePrayerReason(index);
    });
  }

  function togglePrayerReason(index) {
    const select = $(`prayer-${index}`);
    const reason = $(`reason-${index}`);
    if (!select || !reason) return;
    const required = select.value === "Alone" || select.value === "Not prayed";
    reason.hidden = !required;
    reason.required = required;
  }

  function taskList() {
    const base = BASE_TASKS.map((task) => {
      const input = document.querySelector(`[data-task="${task.id}"]`);
      return { ...task, completed: Boolean(input && input.checked) };
    });
    const custom = [...document.querySelectorAll("[data-custom-task]")].map((input) => ({
      id: input.dataset.taskId,
      title: input.value.trim(),
      completed: Boolean(document.querySelector(`[data-custom-check="${input.dataset.taskId}"]`)?.checked)
    }));
    return [...base, ...custom];
  }

  function renderTaskInputs(savedBase = null) {
    if (!$("taskInputs")) return;
    const initial = savedBase || BASE_TASKS.map((task) => ({ ...task, completed: false }));
    const baseMarkup = initial.map((task) => `
      <label class="task-item">
        <input type="checkbox" data-task="${task.id}" ${task.completed ? "checked" : ""}>
        <span>${escapeHtml(task.title)}</span>
      </label>`).join("");
    const customMarkup = state.customTasks.map((task) => `
      <div class="custom-task">
        <label class="task-item">
          <input type="checkbox" data-custom-check="${escapeHtml(task.id)}" ${task.completed ? "checked" : ""}>
          <input type="text" data-custom-task data-task-id="${escapeHtml(task.id)}" maxlength="120" value="${escapeHtml(task.title)}" aria-label="Task name">
        </label>
        <button type="button" class="icon-button remove-task" data-remove-task="${escapeHtml(task.id)}" aria-label="Remove task">×</button>
      </div>`).join("");
    $("taskInputs").innerHTML = baseMarkup + customMarkup;
    $("taskInputs").querySelectorAll("[data-remove-task]").forEach((button) => {
      button.onclick = () => {
        const current = taskList();
        const base = current.filter((task) => BASE_TASKS.some((item) => item.id === task.id));
        state.customTasks = current.filter((task) =>
          !BASE_TASKS.some((item) => item.id === task.id) && task.id !== button.dataset.removeTask
        );
        renderTaskInputs(base.length ? base : initial);
      };
    });
  }

  function addTask() {
    if (state.customTasks.length >= 28) {
      toast("A diary entry can have up to 30 tasks.", "error");
      return;
    }
    const current = taskList();
    const base = current.filter((task) => BASE_TASKS.some((item) => item.id === task.id));
    state.customTasks = current.filter((task) => !BASE_TASKS.some((item) => item.id === task.id));
    const randomId = crypto.randomUUID ? crypto.randomUUID().replace(/-/g, "").slice(0, 12) : `${Date.now()}${Math.random().toString(16).slice(2, 8)}`;
    state.customTasks.push({ id: `task_${randomId}`, title: "", completed: false });
    renderTaskInputs(base);
    const taskInputs = $("taskInputs").querySelectorAll("[data-custom-task]");
    taskInputs[taskInputs.length - 1]?.focus();
  }

  function formatDuration(value) {
    if (value === null) return "Choose wake and sleep times to calculate duration.";
    return `${Math.floor(value / 60)}h ${value % 60}m`;
  }

  function updateDuration() {
    const hours = Number($("screenHours").value || 0);
    const mins = Number($("screenMinutes").value || 0);
    $("screenTimeTotal").textContent = `${hours * 60 + mins} minutes total`;
    $("sleepDuration").textContent = formatDuration(sleepDuration({
      wakeTime: $("wakeTime").value,
      sleepTime: $("sleepTime").value
    }));
  }

  function collectEntry() {
    const hours = Number($("screenHours").value || 0);
    const minutes = Number($("screenMinutes").value || 0);
    const tasks = taskList();
    if (tasks.some((task) => !task.title)) throw new Error("Finish or remove each blank task.");
    if (!Number.isInteger(hours) || hours < 0 || !Number.isInteger(minutes) || minutes < 0 || minutes > 59 || hours * 60 + minutes > 1440) {
      throw new Error("Enter a valid screen-time duration, up to 24 hours.");
    }
    const prayers = PRAYERS.map((_, index) => ({
      status: $(`prayer-${index}`).value,
      reason: $(`reason-${index}`).value.trim()
    }));
    if (prayers.some((prayer) => !prayer.status)) throw new Error("Choose a status for each prayer.");
    if (prayers.some((prayer) => prayer.status !== "Jamaat" && !prayer.reason)) {
      throw new Error("Add a reason for each prayer not performed in congregation.");
    }
    return {
      entryId: state.currentEntryId,
      date: $("entryDate").value,
      day: Number($("entryDay").value),
      prayers,
      screenTimeMinutes: hours * 60 + minutes,
      wakeTime: $("wakeTime").value,
      sleepTime: $("sleepTime").value,
      activities: $("activities").value.trim(),
      tasks,
      notes: $("notes").value.trim()
    };
  }

  async function saveEntry(event) {
    event.preventDefault();
    const button = $("saveEntry");
    button.disabled = true;
    button.textContent = "Saving…";
    try {
      const entry = collectEntry();
      if (state.guestMode) {
        const result = await api("saveGuestEntry", { entry });
        state.entries.push(result.entry);
        state.entries = sortedEntries();
        renderOverview();
        renderHistory();
        renderInsights();
        startNewEntry();
        toast("Diary entry saved to Google Sheets.", "success");
        return;
      }
      const result = await api("saveEntry", { entry });
      state.currentEntryId = result.entry.entryId;
      await refreshAccount();
      $("entryDate").value = result.entry.date;
      $("entryHeading").textContent = "Update your daily check-in";
      $("saveEntry").textContent = "Save changes";
      $("deleteEntry").hidden = false;
      toast("Your diary has been saved.", "success");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      button.disabled = false;
      button.textContent = state.currentEntryId ? "Save changes" : "Save diary";
    }
  }

  async function deleteEntry() {
    if (!state.currentEntryId || !window.confirm("Delete this diary entry? This cannot be undone.")) return;
    const button = $("deleteEntry");
    button.disabled = true;
    try {
      await api("deleteEntry", { entryId: state.currentEntryId });
      state.entries = state.entries.filter((entry) => entry.entryId !== state.currentEntryId);
      state.currentEntryId = "";
      renderOverview();
      renderHistory();
      renderInsights();
      toast("Diary entry deleted.", "success");
      startNewEntry(localDate());
    } catch (error) {
      toast(error.message, "error");
    } finally {
      button.disabled = false;
    }
  }

  function renderHistory() {
    const entries = sortedEntries();
    $("historyContent").innerHTML = entries.length ? `
      <div class="table-wrap">
        <table>
          <thead><tr><th>Date</th><th>Tasks</th><th>Completion</th><th>Screen time</th><th>Sleep</th><th>Actions</th></tr></thead>
          <tbody>${entries.map((entry) => {
            const stats = taskStats([entry]);
            return `<tr>
              <td>${dateLabel(entry.date)}</td>
              <td>${stats.completed} / ${stats.total}</td>
              <td><span class="badge">${stats.percent}%</span></td>
              <td>${minutesLabel(entry.screenTimeMinutes)}</td>
              <td>${minutesLabel(sleepDuration(entry))}</td>
              <td><button class="text-button" data-edit="${escapeHtml(entry.entryId)}">Edit</button></td>
            </tr>`;
          }).join("")}</tbody>
        </table>
      </div>` : `<div class="empty-state"><span class="empty-icon">▤</span><strong>Your diary history is empty</strong><span>Saved entries will appear here.</span></div>`;
    $("historyContent").querySelectorAll("[data-edit]").forEach((button) => {
      button.onclick = () => openEntry(button.dataset.edit);
    });
  }

  function renderInsights() {
    const entries = periodEntries($("insightRange").value);
    const stats = taskStats(entries);
    $("insightEntries").textContent = entries.length;
    $("insightCompleted").textContent = stats.completed;
    $("insightPending").textContent = stats.pending;
    $("insightPercent").textContent = `${stats.percent}%`;
    $("insightProgress").style.width = `${stats.percent}%`;
    $("insightScreen").textContent = minutesLabel(average(entries.map((entry) => entry.screenTimeMinutes)));
    $("insightSleep").textContent = minutesLabel(average(entries.map(sleepDuration)));
    const dailyRows = sortedEntries(entries).map((entry) => {
      const daily = taskStats([entry]);
      return `<tr><td>${dateLabel(entry.date)}</td><td>${daily.completed}</td><td>${daily.pending}</td><td>${daily.percent}%</td><td>${minutesLabel(entry.screenTimeMinutes)}</td><td>${minutesLabel(sleepDuration(entry))}</td></tr>`;
    }).join("");
    $("insightTable").innerHTML = dailyRows
      ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Complete</th><th>Pending</th><th>Completion</th><th>Screen time</th><th>Sleep</th></tr></thead><tbody>${dailyRows}</tbody></table></div>`
      : `<div class="empty-state compact"><strong>No entries in this period</strong><span>Try another date range or add a diary entry.</span></div>`;
  }

  async function loadLeaderboard() {
    const period = $("leaderboardPeriod").value;
    $("leaderboardContent").innerHTML = `<div class="loading-state">Loading public rankings…</div>`;
    try {
      const result = await api("getLeaderboard", { period });
      state.leaderboard = result.leaderboard || [];
      $("leaderboardContent").innerHTML = state.leaderboard.length
        ? `<div class="table-wrap"><table>
          <thead><tr><th>Rank</th><th>Member</th><th>Tasks completed</th><th>Completion</th><th>Consistency</th><th>Points</th><th>Rating</th></tr></thead>
          <tbody>${state.leaderboard.map((member) => `<tr>
            <td><span class="rank-number">${member.rank}</span></td>
            <td><span class="member-cell"><span class="avatar small">${escapeHtml(member.initials)}</span><strong>${escapeHtml(member.name)}</strong></span></td>
            <td>${member.completedTasks}</td>
            <td>${member.completionPercent}%</td>
            <td>${member.consistencyPercent}%</td>
            <td><strong>${member.productivityPoints}</strong></td>
            <td>${escapeHtml(member.rating)}</td>
          </tr>`).join("")}</tbody></table></div>`
        : `<div class="empty-state"><span class="empty-icon">◎</span><strong>No public rankings yet</strong><span>Members who opt in will appear here. Private diary details are never shared.</span></div>`;
    } catch (error) {
      $("leaderboardContent").innerHTML = `<div class="empty-state error-state"><strong>Could not load the leaderboard</strong><span>${escapeHtml(error.message)}</span><button class="button secondary" id="retryLeaderboard">Try again</button></div>`;
      $("retryLeaderboard").onclick = loadLeaderboard;
    }
  }

  async function updateLeaderboardPreference(enabled) {
    $("leaderboardOptIn").checked = enabled;
    $("leaderboardOptInSettings").checked = enabled;
    $("leaderboardOptIn").disabled = true;
    try {
      const result = await api("setLeaderboardOptIn", { enabled });
      state.profile = result.profile;
      toast(enabled ? "You are now included in the public leaderboard." : "You have left the public leaderboard.", "success");
      if ($("page-leaderboard") && !$("page-leaderboard").hidden) loadLeaderboard();
    } catch (error) {
      $("leaderboardOptIn").checked = !enabled;
      toast(error.message, "error");
    } finally {
      $("leaderboardOptIn").disabled = false;
    }
  }

  function selectedReportEntries() {
    const range = $("reportRange").value;
    if (range === "all") return sortedEntries(state.entries).reverse();
    if (range === "custom") {
      const from = $("reportFrom").value;
      const to = $("reportTo").value;
      if (!from || !to || from > to) throw new Error("Choose a valid custom report date range.");
      return state.entries.filter((entry) => entry.date >= from && entry.date <= to).sort((a, b) => a.date.localeCompare(b.date));
    }
    const now = new Date();
    let from = localDate(now);
    if (range === "7") {
      now.setDate(now.getDate() - 6);
      from = localDate(now);
    } else if (range === "30") {
      now.setDate(now.getDate() - 29);
      from = localDate(now);
    } else if (range === "month") {
      from = localDate(new Date(now.getFullYear(), now.getMonth(), 1));
    }
    return state.entries.filter((entry) => entry.date >= from && entry.date <= localDate()).sort((a, b) => a.date.localeCompare(b.date));
  }

  function makeReport() {
    if (!window.jspdf || !window.jspdf.jsPDF) throw new Error("The PDF report library is unavailable. Reload the page and try again.");
    const entries = selectedReportEntries();
    const stats = taskStats(entries);
    const weekly = taskStats(entries.filter((entry) => {
      const last = new Date();
      last.setDate(last.getDate() - 6);
      return entry.date >= localDate(last);
    }));
    const score = stats.total ? Math.round(stats.percent * 0.75 + Math.min(entries.length / 30, 1) * 25) : 0;
    const doc = new window.jspdf.jsPDF({ unit: "pt", format: "a4" });
    const title = "Daily Diary | Personal Performance Report";
    const period = $("reportRange").value === "custom"
      ? `${$("reportFrom").value} to ${$("reportTo").value}`
      : $("reportRange").selectedOptions[0].textContent;
    doc.setProperties({ title, subject: `${state.profile.fullName} - ${period}`, author: "Daily Diary" });
    doc.setFont("helvetica", "bold");
    doc.setFontSize(20);
    doc.setTextColor(25, 55, 48);
    doc.text("Daily Diary", 42, 48);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor(95, 112, 106);
    doc.text("Personal performance report", 42, 66);
    doc.text(`Generated ${new Date().toLocaleDateString()}`, 553, 48, { align: "right" });
    doc.setDrawColor(224, 233, 229);
    doc.line(42, 82, 553, 82);
    doc.setTextColor(28, 48, 43);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(14);
    doc.text(state.profile.fullName, 42, 108);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.text(`User ID: ${state.profile.userId}`, 42, 126);
    doc.text(`Email: ${state.profile.email}`, 42, 141);
    doc.text(`Reporting period: ${period}`, 42, 156);
    const metrics = [
      ["Diary entries", String(entries.length)],
      ["Tasks completed", String(stats.completed)],
      ["Tasks pending", String(stats.pending)],
      ["Completion", `${stats.percent}%`],
      ["Productivity score", `${score}/100`],
      ["Weekly completion", `${weekly.percent}%`],
      ["Avg. screen time", minutesLabel(average(entries.map((entry) => entry.screenTimeMinutes)))],
      ["Avg. sleep", minutesLabel(average(entries.map(sleepDuration)))]
    ];
    let y = 179;
    metrics.forEach(([label, value], index) => {
      const x = 42 + (index % 2) * 258;
      if (index && index % 2 === 0) y += 46;
      doc.setFillColor(246, 249, 247);
      doc.roundedRect(x, y, 246, 38, 6, 6, "F");
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 109);
      doc.text(label, x + 12, y + 15);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(12);
      doc.setTextColor(25, 55, 48);
      doc.text(value, x + 12, y + 31);
      doc.setFont("helvetica", "normal");
    });
    y += 58;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.text("Date-wise activity", 42, y);
    const rows = entries.map((entry) => {
      const counts = taskStats([entry]);
      const activity = `${(entry.tasks || []).filter((task) => task.completed).map((task) => task.title).join(", ")}${entry.activities ? ` | ${entry.activities}` : ""}`;
      return [
        entry.date,
        `${counts.completed}/${counts.total} (${counts.percent}%)`,
        minutesLabel(entry.screenTimeMinutes),
        minutesLabel(sleepDuration(entry)),
        activity || "—"
      ];
    });
    if (typeof doc.autoTable !== "function") throw new Error("The PDF table component is unavailable.");
    doc.autoTable({
      startY: y + 12,
      head: [["Date", "Tasks", "Screen time", "Sleep", "Activities"]],
      body: rows.length ? rows : [["—", "—", "—", "—", "No entries in this period"]],
      margin: { left: 42, right: 42, bottom: 42 },
      styles: { font: "helvetica", fontSize: 8, cellPadding: 5, overflow: "linebreak", textColor: [39, 57, 51] },
      headStyles: { fillColor: [34, 96, 76], textColor: [255, 255, 255], fontStyle: "bold" },
      alternateRowStyles: { fillColor: [247, 250, 248] },
      columnStyles: { 0: { cellWidth: 68 }, 1: { cellWidth: 76 }, 2: { cellWidth: 64 }, 3: { cellWidth: 54 }, 4: { cellWidth: "auto" } }
    });
    const pageCount = doc.internal.getNumberOfPages();
    for (let page = 1; page <= pageCount; page++) {
      doc.setPage(page);
      doc.setFontSize(8);
      doc.setTextColor(130, 140, 136);
      doc.text("Daily Diary | Private personal report", 42, 810);
      doc.text(`Page ${page} of ${pageCount}`, 553, 810, { align: "right" });
    }
    return doc;
  }

  function downloadReport() {
    try {
      makeReport().save(`daily-diary-report-${localDate()}.pdf`);
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function shareReport() {
    try {
      const doc = makeReport();
      const blob = doc.output("blob");
      const file = new File([blob], `daily-diary-report-${localDate()}.pdf`, { type: "application/pdf" });
      const cap = window.Capacitor;
      const plugins = cap && cap.isNativePlatform && cap.isNativePlatform() && cap.Plugins;
      if (plugins && plugins.Filesystem && plugins.Share) {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let binary = "";
        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        const saved = await plugins.Filesystem.writeFile({
          path: file.name,
          data: btoa(binary),
          directory: "CACHE",
          recursive: true
        });
        await plugins.Share.share({ title: "Daily Diary report", text: "My personal Daily Diary performance report.", files: [saved.uri], dialogTitle: "Share report" });
        return;
      }
      if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ title: "Daily Diary report", files: [file] });
        return;
      }
      doc.save(file.name);
      toast("This browser cannot share PDF files directly, so the report was downloaded instead.", "info");
    } catch (error) {
      if (error.name !== "AbortError") toast(error.message || "Could not share the PDF report.", "error");
    }
  }

  function updateReportRange() {
    const custom = $("reportRange").value === "custom";
    $("reportCustomDates").hidden = !custom;
  }

  function bindEvents() {
    $("loginForm").addEventListener("submit", login);
    $("registerForm").addEventListener("submit", register);
    $("resetForm").addEventListener("submit", resetPassword);
    $("showLogin").addEventListener("click", () => showAuthForm("loginForm"));
    $("showRegister").addEventListener("click", () => showAuthForm("registerForm"));
    document.querySelectorAll("[data-show-login]").forEach((button) => button.addEventListener("click", () => showAuthForm("loginForm")));
    $("forgotPassword").addEventListener("click", () => {
      $("resetEmail").value = $("loginEmail").value;
      showAuthForm("resetForm");
    });
    $("requestResetButton").addEventListener("click", requestPasswordReset);
    $("logout").onclick = () => signOut(true);
    document.querySelectorAll("[data-page]").forEach((button) => button.addEventListener("click", () => navigate(button.dataset.page)));
    document.querySelectorAll("[data-new-entry]").forEach((button) => button.addEventListener("click", () => startNewEntry()));
    $("todayEntryAction").onclick = () => startNewEntry(localDate());
    $("diaryForm").addEventListener("submit", saveEntry);
    $("deleteEntry").onclick = deleteEntry;
    $("addTask").onclick = addTask;
    $("entryDate").addEventListener("change", () => {
      const date = $("entryDate").value;
      if (date) startNewEntry(date);
    });
    ["screenHours", "screenMinutes", "wakeTime", "sleepTime"].forEach((id) => $(id).addEventListener("input", updateDuration));
    $("insightRange").onchange = () => {
      $("insightCustomDates").hidden = $("insightRange").value !== "custom";
      renderInsights();
    };
    ["rangeFrom", "rangeTo"].forEach((id) => $(id).addEventListener("change", renderInsights));
    $("leaderboardPeriod").onchange = loadLeaderboard;
    $("leaderboardOptIn").onchange = (event) => updateLeaderboardPreference(event.currentTarget.checked);
    $("leaderboardOptInSettings").onchange = (event) => updateLeaderboardPreference(event.currentTarget.checked);
    $("logoutSettings").onclick = () => signOut(true);
    $("reportRange").onchange = updateReportRange;
    $("downloadReport").onclick = downloadReport;
    $("shareReport").onclick = shareReport;
    $("themeToggle").onclick = () => {
      const dark = document.documentElement.classList.toggle("dark");
      localStorage.setItem(THEME_KEY, dark ? "dark" : "light");
    };
    $("customTaskHint").textContent = "Tasks are private to your account and do not include prayer data in public rankings.";
  }

  async function loadGuestDiary() {
    if (!state.guestToken) {
      const session = await api("startGuestSession");
      state.guestToken = session.guestToken;
      localStorage.setItem(GUEST_TOKEN_KEY, state.guestToken);
    }
    const result = await api("getGuestEntries");
    state.entries = result.entries || [];
    renderOverview();
    renderHistory();
    renderInsights();
  }

  function start() {
    if (localStorage.getItem(THEME_KEY) === "dark") document.documentElement.classList.add("dark");
    renderPrayerInputs();
    bindEvents();
    state.token = "";
    state.profile = { userId: "Guest", fullName: "Guest", email: "Account setup paused", leaderboardOptIn: false };
    state.entries = [];
    showApp();
    renderOverview();
    renderHistory();
    renderInsights();
    navigate("overview");
    loadGuestDiary().catch((error) => toast(error.message, "error"));
  }

  start();
})();
