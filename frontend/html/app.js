const authView = document.getElementById('auth-view');
const appView = document.getElementById('app-view');

const loginForm = document.getElementById('login-form');
const loginUsernameEl = document.getElementById('login-username');
const loginPasswordEl = document.getElementById('login-password');
const loginBtn = document.getElementById('login-btn');
const loginFeedbackEl = document.getElementById('login-feedback');

const currentUsernameEl = document.getElementById('current-username');
const toggleAdminBtn = document.getElementById('toggle-admin-btn');
const logoutBtn = document.getElementById('logout-btn');

const adminPanel = document.getElementById('admin-panel');
const createUserForm = document.getElementById('create-user-form');
const newUsernameEl = document.getElementById('new-username');
const newPasswordEl = document.getElementById('new-password');
const createUserBtn = document.getElementById('create-user-btn');
const adminFeedbackEl = document.getElementById('admin-feedback');
const adminUsersBody = document.getElementById('admin-users-body');

const bpForm = document.getElementById('bp-form');
const systolicEl = document.getElementById('systolic');
const diastolicEl = document.getElementById('diastolic');
const pulseEl = document.getElementById('pulse');
const measuredAtEl = document.getElementById('measured-at');
const noteEl = document.getElementById('note');
const submitBtn = document.getElementById('submit-btn');
const formFeedbackEl = document.getElementById('form-feedback');

const daysFilterEl = document.getElementById('days-filter');
const exportCsvBtn = document.getElementById('export-csv-btn');
const tbodyEl = document.getElementById('measurements-body');

const statAvgBpEl = document.getElementById('stat-avg-bp');
const statAvgBadgeEl = document.getElementById('stat-avg-badge');
const statAvgPulseEl = document.getElementById('stat-avg-pulse');
const statRangeEl = document.getElementById('stat-range');
const statCountEl = document.getElementById('stat-count');

let chartInstance = null;
let currentRows = [];
let currentUser = null;

const fp = flatpickr(measuredAtEl, {
  enableTime: true,
  time_24hr: true,
  dateFormat: 'd/m/Y H:i',
  locale: 'pl',
  allowInput: true,
  disableMobile: true,
  defaultDate: new Date(),
});

function setNowToInput() {
  fp.setDate(new Date(), true);
}

function showFeedback(el, message, type) {
  el.textContent = message;
  el.className = `feedback ${type}`;
}

function classifyBP(sys, dia) {
  if (sys >= 140 || dia >= 90) return { label: 'Nadciśnienie', cls: 'badge-high' };
  if (sys >= 130 || dia >= 85) return { label: 'Wysokie praw.', cls: 'badge-warn' };
  if (sys >= 120 || dia >= 80) return { label: 'Prawidłowe', cls: 'badge-norm' };
  if (sys < 90 || dia < 60) return { label: 'Niskie', cls: 'badge-low' };
  return { label: 'Optymalne', cls: 'badge-ok' };
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatDateTime(isoString) {
  const d = new Date(isoString);
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatShortDateTime(isoString) {
  const d = new Date(isoString);
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function showAuthView() {
  currentUser = null;
  currentRows = [];
  if (chartInstance) {
    chartInstance.destroy();
    chartInstance = null;
  }
  appView.hidden = true;
  adminPanel.hidden = true;
  toggleAdminBtn.hidden = true;
  authView.hidden = false;
}

async function enterApp(user) {
  currentUser = user;
  currentUsernameEl.textContent = user.username;
  authView.hidden = true;
  appView.hidden = false;
  adminPanel.hidden = true;
  toggleAdminBtn.hidden = user.role !== 'admin';
  setNowToInput();
  await loadData();
  if (user.role === 'admin') {
    await loadAdminUsers();
  }
}

function renderStats(stats) {
  statCountEl.textContent = stats.count ?? 0;

  if (!stats.count) {
    statAvgBpEl.textContent = '—';
    statAvgBadgeEl.innerHTML = '';
    statAvgPulseEl.textContent = '—';
    statRangeEl.textContent = '—';
    return;
  }

  statAvgBpEl.textContent = `${stats.avg_systolic}/${stats.avg_diastolic}`;
  const cls = classifyBP(stats.avg_systolic, stats.avg_diastolic);
  statAvgBadgeEl.innerHTML = `<span class="badge ${cls.cls}">${cls.label}</span>`;

  statAvgPulseEl.textContent = `${stats.avg_pulse} bpm`;
  statRangeEl.textContent = `SYS ${stats.min_systolic}–${stats.max_systolic} / DIA ${stats.min_diastolic}–${stats.max_diastolic}`;
}

function renderTable(rows) {
  tbodyEl.innerHTML = '';

  if (!rows.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 6;
    td.textContent = 'Brak zapisanych pomiarów w wybranym okresie.';
    tr.appendChild(td);
    tbodyEl.appendChild(tr);
    return;
  }

  for (const row of rows) {
    const tr = document.createElement('tr');
    const status = classifyBP(row.systolic, row.diastolic);

    const tdDate = document.createElement('td');
    tdDate.textContent = formatDateTime(row.measured_at);

    const tdBp = document.createElement('td');
    tdBp.innerHTML = `<strong>${row.systolic}/${row.diastolic}</strong>`;

    const tdStatus = document.createElement('td');
    tdStatus.innerHTML = `<span class="badge ${status.cls}">${status.label}</span>`;

    const tdPulse = document.createElement('td');
    tdPulse.textContent = `${row.pulse} bpm`;

    const tdNote = document.createElement('td');
    tdNote.className = 'note-cell';
    tdNote.textContent = row.note || '—';

    const tdActions = document.createElement('td');
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'outline secondary btn-small btn-delete';
    delBtn.dataset.id = row.id;
    delBtn.textContent = 'Usuń';
    tdActions.appendChild(delBtn);

    tr.append(tdDate, tdBp, tdStatus, tdPulse, tdNote, tdActions);
    tbodyEl.appendChild(tr);
  }
}

function renderChart(rows) {
  const ctx = document.getElementById('bp-chart');
  const chronological = [...rows].reverse();

  const labels = chronological.map((r) => formatShortDateTime(r.measured_at));
  const sysData = chronological.map((r) => r.systolic);
  const diaData = chronological.map((r) => r.diastolic);
  const pulData = chronological.map((r) => r.pulse);

  const isDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const textColor = isDark ? '#cbd5e1' : '#334155';
  const gridColor = 'rgba(128, 128, 128, 0.2)';

  if (chartInstance) {
    chartInstance.destroy();
  }

  chartInstance = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          label: 'Skurczowe (SYS)',
          data: sysData,
          borderColor: '#ef4444',
          backgroundColor: 'rgba(239, 68, 68, 0.15)',
          tension: 0.25,
          pointRadius: 4,
        },
        {
          label: 'Rozkurczowe (DIA)',
          data: diaData,
          borderColor: '#3b82f6',
          backgroundColor: 'rgba(59, 130, 246, 0.15)',
          tension: 0.25,
          pointRadius: 4,
        },
        {
          label: 'Tętno (PUL)',
          data: pulData,
          borderColor: '#10b981',
          backgroundColor: 'rgba(16, 185, 129, 0.15)',
          borderDash: [5, 5],
          tension: 0.25,
          pointRadius: 3,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { labels: { color: textColor } } },
      scales: {
        x: { ticks: { color: textColor, maxRotation: 45 }, grid: { color: gridColor } },
        y: { suggestedMin: 50, suggestedMax: 160, ticks: { color: textColor }, grid: { color: gridColor } },
      },
    },
  });
}

async function loadData() {
  const days = daysFilterEl.value;
  const query = days ? `?days=${encodeURIComponent(days)}` : '';

  try {
    const [measRes, statsRes] = await Promise.all([
      fetch(`/api/measurements${query}`),
      fetch(`/api/stats${query}`),
    ]);

    if (measRes.status === 401 || statsRes.status === 401) {
      showAuthView();
      return;
    }
    if (!measRes.ok || !statsRes.ok) {
      throw new Error('Błąd pobierania danych z API');
    }

    currentRows = await measRes.json();
    const stats = await statsRes.json();

    renderStats(stats);
    renderTable(currentRows);
    renderChart(currentRows);
  } catch (err) {
    console.error(err);
    tbodyEl.innerHTML = '<tr><td colspan="6">Nie udało się pobrać danych z serwera.</td></tr>';
  }
}

async function loadAdminUsers() {
  try {
    const res = await fetch('/api/admin/users');
    if (!res.ok) return;
    const users = await res.json();

    adminUsersBody.innerHTML = '';
    for (const u of users) {
      const tr = document.createElement('tr');

      const tdName = document.createElement('td');
      tdName.textContent = u.username;

      const tdRole = document.createElement('td');
      tdRole.textContent = u.role === 'admin' ? 'Administrator' : 'Użytkownik';

      const tdCount = document.createElement('td');
      tdCount.textContent = u.measurements_count;

      const tdAct = document.createElement('td');
      if (u.id !== currentUser.id) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'outline secondary btn-small btn-del-user';
        delBtn.dataset.id = u.id;
        delBtn.dataset.username = u.username;
        delBtn.textContent = 'Usuń';
        tdAct.appendChild(delBtn);
      }

      tr.append(tdName, tdRole, tdCount, tdAct);
      adminUsersBody.appendChild(tr);
    }
  } catch (err) {
    console.error(err);
  }
}

// --- Zdarzenia ---
loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  showFeedback(loginFeedbackEl, '', '');
  loginBtn.disabled = true;

  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: loginUsernameEl.value.trim(),
        password: loginPasswordEl.value,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      showFeedback(loginFeedbackEl, data.error || 'Błąd logowania', 'error');
      return;
    }

    loginPasswordEl.value = '';
    await enterApp(data.user);
  } catch (err) {
    console.error(err);
    showFeedback(loginFeedbackEl, 'Błąd połączenia z serwerem.', 'error');
  } finally {
    loginBtn.disabled = false;
  }
});

logoutBtn.addEventListener('click', async () => {
  await fetch('/api/logout', { method: 'POST' });
  showAuthView();
});

toggleAdminBtn.addEventListener('click', () => {
  adminPanel.hidden = !adminPanel.hidden;
  if (!adminPanel.hidden) loadAdminUsers();
});

createUserForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  showFeedback(adminFeedbackEl, '', '');
  createUserBtn.disabled = true;

  try {
    const res = await fetch('/api/admin/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: newUsernameEl.value.trim(),
        password: newPasswordEl.value,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      showFeedback(adminFeedbackEl, data.error || 'Nie udało się dodać użytkownika.', 'error');
      return;
    }

    newUsernameEl.value = '';
    newPasswordEl.value = '';
    showFeedback(adminFeedbackEl, `Dodano profil: ${data.username}`, 'success');
    await loadAdminUsers();
  } catch (err) {
    console.error(err);
    showFeedback(adminFeedbackEl, 'Błąd połączenia z serwerem.', 'error');
  } finally {
    createUserBtn.disabled = false;
  }
});

adminUsersBody.addEventListener('click', async (e) => {
  const btn = e.target.closest('.btn-del-user');
  if (!btn) return;

  if (!confirm(`Usunąć profil "${btn.dataset.username}" wraz ze wszystkimi jego pomiarami?`)) return;

  try {
    const res = await fetch(`/api/admin/users/${btn.dataset.id}`, { method: 'DELETE' });
    if (!res.ok) {
      const data = await res.json();
      alert(data.error || 'Błąd usuwania użytkownika.');
      return;
    }
    await loadAdminUsers();
  } catch (err) {
    console.error(err);
  }
});

bpForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  showFeedback(formFeedbackEl, '', '');
  submitBtn.disabled = true;

  const selectedDate = fp.parseDate(measuredAtEl.value, 'd/m/Y H:i') || fp.selectedDates[0];
  if (!selectedDate || Number.isNaN(selectedDate.getTime())) {
    showFeedback(formFeedbackEl, 'Podaj datę w formacie DD/MM/RRRR GG:MM', 'error');
    submitBtn.disabled = false;
    return;
  }

  const payload = {
    systolic: Number(systolicEl.value),
    diastolic: Number(diastolicEl.value),
    pulse: Number(pulseEl.value),
    measured_at: selectedDate.toISOString(),
    note: noteEl.value.trim(),
  };

  try {
    const res = await fetch('/api/measurements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (res.status === 401) {
      showAuthView();
      return;
    }
    const data = await res.json();
    if (!res.ok) {
      showFeedback(formFeedbackEl, data.error || 'Błąd zapisu pomiaru.', 'error');
      return;
    }

    systolicEl.value = '';
    diastolicEl.value = '';
    pulseEl.value = '';
    noteEl.value = '';
    setNowToInput();
    showFeedback(formFeedbackEl, 'Pomiar zapisany.', 'success');
    await loadData();
    if (currentUser?.role === 'admin' && !adminPanel.hidden) {
      await loadAdminUsers();
    }
  } catch (err) {
    console.error(err);
    showFeedback(formFeedbackEl, 'Błąd połączenia z serwerem.', 'error');
  } finally {
    submitBtn.disabled = false;
  }
});

tbodyEl.addEventListener('click', async (e) => {
  const btn = e.target.closest('.btn-delete');
  if (!btn) return;
  if (!confirm('Usunąć ten pomiar?')) return;

  try {
    const res = await fetch(`/api/measurements/${btn.dataset.id}`, { method: 'DELETE' });
    if (res.status === 401) {
      showAuthView();
      return;
    }
    if (!res.ok) throw new Error('Błąd usuwania');
    await loadData();
    if (currentUser?.role === 'admin' && !adminPanel.hidden) {
      await loadAdminUsers();
    }
  } catch (err) {
    console.error(err);
    alert('Nie udało się usunąć pomiaru.');
  }
});

daysFilterEl.addEventListener('change', loadData);

exportCsvBtn.addEventListener('click', () => {
  if (!currentRows.length) return;

  const header = ['Data i godzina', 'Skurczowe', 'Rozkurczowe', 'Tętno', 'Notatka'];
  const lines = [header.join(';')];

  for (const r of currentRows) {
    const safeNote = `"${String(r.note || '').replaceAll('"', '""')}"`;
    lines.push([formatDateTime(r.measured_at), r.systolic, r.diastolic, r.pulse, safeNote].join(';'));
  }

  const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `pomiary-${currentUser.username}-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
});

// Start aplikacji
(async function init() {
  try {
    const res = await fetch('/api/me');
    if (res.ok) {
      const data = await res.json();
      await enterApp(data.user);
    } else {
      showAuthView();
    }
  } catch {
    showAuthView();
  }
})();
// --- Dyktowanie pomiarów (MediaRecorder -> lokalny Whisper) ---
(function initVoiceInput() {
  const voiceBtn = document.getElementById('voice-btn');
  if (!voiceBtn) return;

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
    voiceBtn.disabled = true;
    voiceBtn.title = 'Nagrywanie audio wymaga HTTPS oraz nowoczesnej przeglądarki.';
    return;
  }

  const WORD_NUMS = {
    zero: 0, jeden: 1, jedna: 1, dwa: 2, dwie: 2, trzy: 3, cztery: 4,
    pięć: 5, sześć: 6, siedem: 7, osiem: 8, dziewięć: 9,
    dziesięć: 10, jedenaście: 11, dwanaście: 12, trzynaście: 13, czternaście: 14,
    piętnaście: 15, szesnaście: 16, siedemnaście: 17, osiemnaście: 18, dziewiętnaście: 19,
    dwadzieścia: 20, trzydzieści: 30, czterdzieści: 40, pięćdziesiąt: 50,
    sześćdziesiąt: 60, siedemdziesiąt: 70, osiemdziesiąt: 80, dziewięćdziesiąt: 90,
    sto: 100, dwieście: 200,
  };

  function extractNumbers(transcript) {
    const tokens = transcript.toLowerCase().replaceAll(',', ' ').split(/\s+/);
    const numbers = [];
    let current = null;

    const flush = () => {
      if (current !== null) {
        numbers.push(current);
        current = null;
      }
    };

    for (const raw of tokens) {
      const token = raw.replace(/[.;:!?]/g, '');
      if (/^\d+$/.test(token)) {
        flush();
        numbers.push(Number(token));
        continue;
      }
      if (token in WORD_NUMS) {
        const val = WORD_NUMS[token];
        if (current === null) {
          current = val;
        } else if (val >= 100 || (val >= 10 && current % 100 !== 0)) {
          flush();
          current = val;
        } else if (val < 10 && (current % 10 !== 0 || (current % 100 >= 10 && current % 100 < 20))) {
          flush();
          current = val;
        } else {
          current += val;
        }
      } else {
        flush();
      }
    }
    flush();
    return numbers;
  }

  let mediaRecorder = null;
  let audioChunks = [];
  let activeStream = null;
  let isRecording = false;

  voiceBtn.addEventListener('click', async () => {
    if (isRecording && mediaRecorder) {
      mediaRecorder.stop();
      return;
    }

    try {
      activeStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioChunks = [];
      mediaRecorder = new MediaRecorder(activeStream);

      mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) audioChunks.push(e.data);
      };

      mediaRecorder.onstop = async () => {
        isRecording = false;
        if (activeStream) {
          activeStream.getTracks().forEach((t) => t.stop());
          activeStream = null;
        }

        voiceBtn.disabled = true;
        voiceBtn.textContent = 'Przetwarzam...';
        showFeedback(formFeedbackEl, 'Wysyłanie nagrania do lokalnego Whispera...', 'success');

        try {
          const mimeType = mediaRecorder.mimeType || audioChunks[0]?.type || 'audio/webm';
          const audioBlob = new Blob(audioChunks, { type: mimeType });

          const res = await fetch('/api/transcribe', {
            method: 'POST',
            headers: { 'Content-Type': mimeType.split(';')[0] || 'application/octet-stream' },
            body: audioBlob,
          });

          if (res.status === 401) {
            showAuthView();
            return;
          }

          const data = await res.json();
          if (!res.ok) {
            showFeedback(formFeedbackEl, data.error || 'Błąd rozpoznawania mowy.', 'error');
            return;
          }

          const transcript = (data.text || '').trim();
          const nums = extractNumbers(transcript);

          if (nums.length < 2) {
            showFeedback(formFeedbackEl, `Usłyszano: „${transcript || '(cisza)'}” – podaj minimum 2 liczby (SYS i DIA).`, 'error');
            return;
          }

          systolicEl.value = nums[0];
          diastolicEl.value = nums[1];
          if (nums.length >= 3) {
            pulseEl.value = nums[2];
          }

          const noteMatch = transcript.match(/\b(?:notatka|uwaga|komentarz)\b[:\s]*(.+)$/i);
          if (noteMatch && noteMatch[1]) {
            noteEl.value = noteMatch[1].trim();
          }

          showFeedback(formFeedbackEl, `Rozpoznano: „${transcript}”. Sprawdź i kliknij Zapisz.`, 'success');
        } catch (err) {
          console.error(err);
          showFeedback(formFeedbackEl, 'Błąd połączenia z serwerem podczas transkrypcji.', 'error');
        } finally {
          voiceBtn.disabled = false;
          voiceBtn.textContent = 'Dyktuj pomiar';
        }
      };

      mediaRecorder.start();
      isRecording = true;
      voiceBtn.textContent = 'Stop (nagrywam...)';
      showFeedback(formFeedbackEl, 'Mów np. „120 na 80 tętno 72”, potem kliknij Stop.', 'success');
    } catch (err) {
      console.error(err);
      showFeedback(formFeedbackEl, 'Brak dostępu do mikrofonu (wymagane HTTPS i zgoda w przeglądarce).', 'error');
    }
  });
})();
