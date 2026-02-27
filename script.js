/* ============================================
   Tabata Timer PWA — Main Application Logic
   ============================================ */

// ---- State ----
let audioCtx = null;
const audioBuffers = {};
let timerInterval = null;
let remainingTime = 0;
let phase = 'idle'; // idle | warmup | exercise | rest | done
let currentSet = 0;
let paused = false;
let totalWorkoutTime = 0;
let elapsedWorkoutTime = 0;
let wakeLock = null;
let audioInitialized = false;

// Audio file keys
const SOUNDS = ['warmup', 'exercise', 'rest', 'beep', 'finished'];

// ---- DOM References ----
const els = {
    settingsPanel: () => document.getElementById('settings-panel'),
    warmup: () => document.getElementById('warmup'),
    exercise: () => document.getElementById('exercise'),
    rest: () => document.getElementById('rest'),
    sets: () => document.getElementById('sets'),
    timeDisplay: () => document.getElementById('time-display'),
    setDisplay: () => document.getElementById('set-display'),
    phaseLabel: () => document.getElementById('phase-label'),
    progressBar: () => document.getElementById('progress-bar'),
    startBtn: () => document.getElementById('start-btn'),
    pauseBtn: () => document.getElementById('pause-btn'),
    resumeBtn: () => document.getElementById('resume-btn'),
    resetBtn: () => document.getElementById('reset-btn'),
    installBanner: () => document.getElementById('install-banner'),
    installBtn: () => document.getElementById('install-btn'),
    installDismiss: () => document.getElementById('install-dismiss'),
    iosHint: () => document.getElementById('ios-install-hint'),
    iosDismiss: () => document.getElementById('ios-dismiss'),
};

// ---- Initialization ----
document.addEventListener('DOMContentLoaded', () => {
    loadSettings();
    registerServiceWorker();
    setupInstallPrompt();
    setupEventListeners();
});

// ---- Service Worker ----
function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('./sw.js')
            .then(reg => console.log('SW registered:', reg.scope))
            .catch(err => console.warn('SW registration failed:', err));
    }
}

// ---- Audio (Web Audio API) ----
async function initAudio() {
    if (audioInitialized) return true;

    try {
        // Create AudioContext (must happen in user gesture handler)
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();

        // iOS Safari requires resume after creation
        if (audioCtx.state === 'suspended') {
            await audioCtx.resume();
        }

        // Fetch and decode all audio files
        const loadPromises = SOUNDS.map(async (name) => {
            try {
                const response = await fetch(`${name}.mp3`);
                const arrayBuffer = await response.arrayBuffer();
                audioBuffers[name] = await audioCtx.decodeAudioData(arrayBuffer);
            } catch (err) {
                console.warn(`Failed to load ${name}.mp3:`, err);
            }
        });

        await Promise.all(loadPromises);
        audioInitialized = true;
        console.log('Audio initialized successfully');
        return true;
    } catch (err) {
        console.error('Audio init failed:', err);
        return false;
    }
}

function playSound(name) {
    if (!audioCtx || !audioBuffers[name]) return;

    try {
        // Resume context if suspended (iOS can suspend it)
        if (audioCtx.state === 'suspended') {
            audioCtx.resume();
        }

        const source = audioCtx.createBufferSource();
        source.buffer = audioBuffers[name];
        source.connect(audioCtx.destination);
        source.start(0);
    } catch (err) {
        console.warn(`Failed to play ${name}:`, err);
    }
}

// ---- Wake Lock ----
async function requestWakeLock() {
    if ('wakeLock' in navigator) {
        try {
            wakeLock = await navigator.wakeLock.request('screen');
            wakeLock.addEventListener('release', () => {
                console.log('Wake lock released');
            });
        } catch (err) {
            console.warn('Wake lock failed:', err);
        }
    }
}

function releaseWakeLock() {
    if (wakeLock) {
        wakeLock.release();
        wakeLock = null;
    }
}

// Re-acquire wake lock if page becomes visible again
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && phase !== 'idle' && phase !== 'done' && !paused) {
        requestWakeLock();
    }
});

// ---- Settings (localStorage) ----
function saveSettings() {
    const settings = {
        warmup: els.warmup().value,
        exercise: els.exercise().value,
        rest: els.rest().value,
        sets: els.sets().value
    };
    localStorage.setItem('tabata-settings', JSON.stringify(settings));
}

function loadSettings() {
    try {
        const saved = JSON.parse(localStorage.getItem('tabata-settings'));
        if (saved) {
            if (saved.warmup !== undefined) els.warmup().value = saved.warmup;
            if (saved.exercise !== undefined) els.exercise().value = saved.exercise;
            if (saved.rest !== undefined) els.rest().value = saved.rest;
            if (saved.sets !== undefined) els.sets().value = saved.sets;
        }
    } catch (e) {
        // Ignore parse errors
    }
}

// ---- Timer Logic ----
function getSettings() {
    return {
        warmup: Math.max(0, parseInt(els.warmup().value, 10) || 0),
        exercise: Math.max(1, parseInt(els.exercise().value, 10) || 20),
        rest: Math.max(1, parseInt(els.rest().value, 10) || 10),
        sets: Math.max(1, parseInt(els.sets().value, 10) || 8)
    };
}

function calculateTotalTime(s) {
    return s.warmup + (s.exercise * s.sets) + (s.rest * (s.sets - 1));
}

async function startTimer() {
    // Initialize audio on first user interaction
    const audioReady = await initAudio();
    if (!audioReady) {
        console.warn('Audio not ready, proceeding without sound');
    }

    const s = getSettings();
    saveSettings();

    currentSet = 1;
    elapsedWorkoutTime = 0;
    totalWorkoutTime = calculateTotalTime(s);

    if (s.warmup > 0) {
        phase = 'warmup';
        remainingTime = s.warmup;
        setPhaseUI('warmup', 'Warm Up');
        playSound('warmup');
    } else {
        phase = 'exercise';
        remainingTime = s.exercise;
        setPhaseUI('exercise', 'Exercise');
        playSound('exercise');
    }

    updateTimeDisplay(remainingTime);
    updateSetDisplay(currentSet, s.sets);
    updateProgress();

    // Collapse settings, show controls
    els.settingsPanel().classList.add('collapsed');
    els.startBtn().classList.add('hidden');
    els.pauseBtn().classList.remove('hidden');
    els.resetBtn().classList.remove('hidden');

    requestWakeLock();

    timerInterval = setInterval(tick, 1000);
}

function tick() {
    remainingTime--;
    elapsedWorkoutTime++;

    const s = getSettings();

    // Countdown beeps at 3, 2, 1
    if (remainingTime >= 0 && remainingTime <= 2) {
        playSound('beep');
        // Flash animation
        const display = els.timeDisplay();
        display.classList.remove('flash');
        void display.offsetWidth; // Force reflow
        display.classList.add('flash');
    }

    if (remainingTime < 0) {
        transitionPhase(s);
    } else {
        updateTimeDisplay(remainingTime);
    }

    updateProgress();
}

function transitionPhase(s) {
    if (phase === 'warmup') {
        // Warmup → first exercise
        phase = 'exercise';
        remainingTime = s.exercise;
        setPhaseUI('exercise', 'Exercise');
        playSound('exercise');
        vibrate();
    } else if (phase === 'exercise') {
        if (currentSet < s.sets) {
            // Exercise → rest
            phase = 'rest';
            remainingTime = s.rest;
            setPhaseUI('rest', 'Rest');
            playSound('rest');
            vibrate();
        } else {
            // Final exercise done
            finishWorkout();
            return;
        }
    } else if (phase === 'rest') {
        // Rest → next exercise
        currentSet++;
        phase = 'exercise';
        remainingTime = s.exercise;
        setPhaseUI('exercise', 'Exercise');
        playSound('exercise');
        vibrate();
        updateSetDisplay(currentSet, s.sets);
    }

    updateTimeDisplay(remainingTime);
}

function finishWorkout() {
    clearInterval(timerInterval);
    timerInterval = null;
    phase = 'done';

    setPhaseUI('done', '🎉 Complete!');
    playSound('finished');
    vibrate([200, 100, 200, 100, 200]);
    updateTimeDisplay(0);
    updateProgress();
    releaseWakeLock();

    // Show reset only
    els.pauseBtn().classList.add('hidden');
    els.resumeBtn().classList.add('hidden');
}

function pauseTimer() {
    if (timerInterval) {
        clearInterval(timerInterval);
        timerInterval = null;
    }
    paused = true;

    els.pauseBtn().classList.add('hidden');
    els.resumeBtn().classList.remove('hidden');
    releaseWakeLock();
}

function resumeTimer() {
    paused = false;
    timerInterval = setInterval(tick, 1000);

    els.resumeBtn().classList.add('hidden');
    els.pauseBtn().classList.remove('hidden');
    requestWakeLock();
}

function resetTimer() {
    clearInterval(timerInterval);
    timerInterval = null;
    phase = 'idle';
    paused = false;
    remainingTime = 0;
    currentSet = 0;
    elapsedWorkoutTime = 0;

    // Reset UI
    document.body.className = '';
    els.phaseLabel().textContent = 'Ready';
    updateTimeDisplay(0);
    els.setDisplay().textContent = '—';
    els.progressBar().style.width = '0%';

    // Show settings, hide active controls
    els.settingsPanel().classList.remove('collapsed');
    els.startBtn().classList.remove('hidden');
    els.pauseBtn().classList.add('hidden');
    els.resumeBtn().classList.add('hidden');
    els.resetBtn().classList.add('hidden');

    releaseWakeLock();
}

// ---- UI Updates ----
function setPhaseUI(phaseName, label) {
    // Remove all phase classes, add new one
    document.body.className = `phase-${phaseName}`;
    els.phaseLabel().textContent = label;
}

function updateTimeDisplay(time) {
    const t = Math.max(0, time);
    const minutes = String(Math.floor(t / 60)).padStart(2, '0');
    const seconds = String(t % 60).padStart(2, '0');
    els.timeDisplay().textContent = `${minutes}:${seconds}`;
}

function updateSetDisplay(current, total) {
    els.setDisplay().textContent = `Set ${current} of ${total}`;
}

function updateProgress() {
    if (totalWorkoutTime <= 0) return;
    const pct = Math.min(100, (elapsedWorkoutTime / totalWorkoutTime) * 100);
    els.progressBar().style.width = `${pct}%`;
}

// ---- Haptic feedback ----
function vibrate(pattern) {
    if ('vibrate' in navigator) {
        navigator.vibrate(pattern || [100]);
    }
}

// ---- Event Listeners ----
function setupEventListeners() {
    els.startBtn().addEventListener('click', startTimer);
    els.pauseBtn().addEventListener('click', pauseTimer);
    els.resumeBtn().addEventListener('click', resumeTimer);
    els.resetBtn().addEventListener('click', resetTimer);

    // Adjustment buttons (+/- for settings)
    document.querySelectorAll('.adj-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const target = document.getElementById(btn.dataset.target);
            const delta = parseInt(btn.dataset.delta, 10);
            const min = parseInt(target.min, 10) || 0;
            const max = parseInt(target.max, 10) || 999;
            const newVal = Math.min(max, Math.max(min, (parseInt(target.value, 10) || 0) + delta));
            target.value = newVal;
            saveSettings();
        });
    });

    // Save on any input change
    ['warmup', 'exercise', 'rest', 'sets'].forEach(id => {
        document.getElementById(id).addEventListener('change', saveSettings);
    });

    // iOS dismiss
    const iosDismiss = els.iosDismiss();
    if (iosDismiss) {
        iosDismiss.addEventListener('click', () => {
            els.iosHint().classList.add('hidden');
            localStorage.setItem('tabata-ios-dismissed', '1');
        });
    }
}

// ---- PWA Install Prompt ----
let deferredPrompt = null;

function setupInstallPrompt() {
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches
        || window.navigator.standalone === true;

    if (isStandalone) {
        // Already running as PWA, don't show install prompts
        return;
    }

    // Android/Desktop: beforeinstallprompt
    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredPrompt = e;
        showInstallBanner();
    });

    // iOS detection: show manual instructions
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
    if (isIOS && !localStorage.getItem('tabata-ios-dismissed')) {
        // Small delay so it doesn't feel jarring
        setTimeout(() => {
            els.iosHint().classList.remove('hidden');
        }, 2000);
    }
}

function showInstallBanner() {
    const banner = els.installBanner();
    banner.classList.remove('hidden');

    els.installBtn().addEventListener('click', async () => {
        if (deferredPrompt) {
            deferredPrompt.prompt();
            const result = await deferredPrompt.userChoice;
            console.log('Install prompt result:', result.outcome);
            deferredPrompt = null;
        }
        banner.classList.add('hidden');
    });

    els.installDismiss().addEventListener('click', () => {
        banner.classList.add('hidden');
    });
}

// ---- Handle app installed event ----
window.addEventListener('appinstalled', () => {
    console.log('App installed');
    const banner = els.installBanner();
    if (banner) banner.classList.add('hidden');
    const iosHint = els.iosHint();
    if (iosHint) iosHint.classList.add('hidden');
});
