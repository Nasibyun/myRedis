/**
 * Semantic Clone Detector — Frontend App
 * ========================================
 * Handles: code editor UX, API calls, animated results rendering
 */

"use strict";

// ── Configuration ────────────────────────────────────────────
const API_BASE = window.location.origin;
const LOADING_STEPS = ["Preprocessing", "Tokenizing", "Encoding", "Similarity"];

// ── Sample Code Pairs ────────────────────────────────────────
const SAMPLES = [
  {
    label: "Semantic Clone (T4)",
    code1: `public int factorial(int n) {
    if (n <= 1) return 1;
    return n * factorial(n - 1);
}`,
    code2: `public int computeFactorial(int num) {
    int result = 1;
    for (int i = 2; i <= num; i++) {
        result *= i;
    }
    return result;
}`,
  },
  {
    label: "Near-Miss Clone (T3)",
    code1: `public static int binarySearch(int[] arr, int target) {
    int left = 0, right = arr.length - 1;
    while (left <= right) {
        int mid = left + (right - left) / 2;
        if (arr[mid] == target) return mid;
        if (arr[mid] < target) left = mid + 1;
        else right = mid - 1;
    }
    return -1;
}`,
    code2: `public static int search(int[] array, int key) {
    int lo = 0, hi = array.length - 1;
    while (lo <= hi) {
        int mid = (lo + hi) / 2;
        if (array[mid] == key) return mid;
        else if (array[mid] < key) lo = mid + 1;
        else hi = mid - 1;
    }
    return -1; // Not found
}`,
  },
  {
    label: "Not a Clone",
    code1: `public String reverseString(String s) {
    StringBuilder sb = new StringBuilder(s);
    return sb.reverse().toString();
}`,
    code2: `public int[] sortArray(int[] arr) {
    Arrays.sort(arr);
    return arr;
}`,
  },
  {
    label: "Exact Clone (T1)",
    code1: `public double calculateArea(double radius) {
    return Math.PI * radius * radius;
}`,
    code2: `public double calculateArea(double radius) {
    // Same implementation
    return Math.PI * radius * radius;
}`,
  },
];

let currentSampleIndex = 0;

// ── DOM References ───────────────────────────────────────────
const $ = (id) => document.getElementById(id);

const code1El       = $("code1");
const code2El       = $("code2");
const detectBtn     = $("detectBtn");
const resultsPanel  = $("resultsPanel");
const loadingState  = $("loadingState");
const resultContent = $("resultContent");
const errorState    = $("errorState");

// ── Model Status ─────────────────────────────────────────────
async function checkStatus() {
  try {
    const res = await fetch(`${API_BASE}/api/status`);
    const data = await res.json();

    const dot   = $("modelDot");
    const label = $("modelLabel");

    if (data.model.loaded) {
      dot.className = "badge-dot loaded";
      label.textContent = "Neural Model";
    } else if (data.model.error === "no_checkpoint") {
      dot.className = "badge-dot error";
      label.textContent = "Heuristic Mode";
    } else {
      dot.className = "badge-dot error";
      label.textContent = "Model Error";
    }
  } catch {
    $("modelLabel").textContent = "Server offline";
  }
}

// ── Line Number Sync ─────────────────────────────────────────
function syncLineNumbers(textarea, lineNumEl) {
  const lines = textarea.value.split("\n").length;
  const current = lineNumEl.children.length;

  if (lines > current) {
    for (let i = current + 1; i <= lines; i++) {
      const span = document.createElement("span");
      span.textContent = i;
      lineNumEl.appendChild(span);
    }
  } else if (lines < current) {
    while (lineNumEl.children.length > lines) {
      lineNumEl.removeChild(lineNumEl.lastChild);
    }
  }

  // Sync scroll
  lineNumEl.scrollTop = textarea.scrollTop;
}

function updateCharCount(textarea, countEl) {
  const n = textarea.value.length;
  const lines = textarea.value.split("\n").length;
  countEl.textContent = `${n} chars · ${lines} lines`;
}

function setupEditor(textareaId, lineNumId, charCountId) {
  const ta     = $(textareaId);
  const lnEl   = $(lineNumId);
  const ccEl   = $(charCountId);

  function update() {
    syncLineNumbers(ta, lnEl);
    updateCharCount(ta, ccEl);
  }

  ta.addEventListener("input", update);
  ta.addEventListener("scroll", () => { lnEl.scrollTop = ta.scrollTop; });
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const start = ta.selectionStart;
      const end   = ta.selectionEnd;
      ta.value = ta.value.substring(0, start) + "  " + ta.value.substring(end);
      ta.selectionStart = ta.selectionEnd = start + 2;
      update();
    }
  });

  update();
}

// ── Loading Animation ─────────────────────────────────────────
let loadingTimer = null;
let currentStep  = 0;

function startLoading() {
  currentStep = 0;
  LOADING_STEPS.forEach((_, i) => {
    const el = $(`ls${i}`);
    el.className = "ls-item";
  });
  $("ls0").className = "ls-item active";
  $("loadingStep").textContent = "Preprocessing code snippets…";

  loadingTimer = setInterval(() => {
    const prev = $(`ls${currentStep}`);
    if (prev) prev.className = "ls-item done";
    currentStep++;
    if (currentStep < LOADING_STEPS.length) {
      const curr = $(`ls${currentStep}`);
      if (curr) curr.className = "ls-item active";
      $("loadingStep").textContent = [
        "Preprocessing code snippets…",
        "Tokenizing with CodeBERT…",
        "Encoding semantic embeddings…",
        "Computing cosine similarity…",
      ][currentStep];
    } else {
      clearInterval(loadingTimer);
    }
  }, 600);
}

function stopLoading() {
  clearInterval(loadingTimer);
  LOADING_STEPS.forEach((_, i) => {
    const el = $(`ls${i}`);
    el.className = "ls-item done";
  });
}

// ── Show / Hide States ────────────────────────────────────────
function showLoading() {
  loadingState.hidden  = false;
  resultContent.hidden = true;
  errorState.hidden    = true;
  resultsPanel.style.minHeight = "280px";
}
function showResult() {
  loadingState.hidden  = true;
  resultContent.hidden = false;
  errorState.hidden    = true;
}
function showError(title, msg) {
  loadingState.hidden  = true;
  resultContent.hidden = true;
  errorState.hidden    = false;
  $("errorTitle").textContent = title;
  $("errorMsg").textContent   = msg;
}

// ── Render Result ─────────────────────────────────────────────
function renderResult(data) {
  const isClone   = data.is_clone;
  const sim       = data.similarity;
  const threshold = data.threshold ?? 0.5;
  const pct       = Math.round(sim * 100);

  // Verdict banner
  const banner = $("verdictBanner");
  banner.className = `verdict-banner ${isClone ? "clone" : "no-clone"}`;

  const icon  = $("verdictIcon");
  const label = $("verdictLabel");

  icon.textContent  = isClone ? "✓" : "✗";
  icon.className    = `verdict-icon ${isClone ? "clone" : "no-clone"}`;
  label.textContent = isClone ? "Clone Detected" : "Not a Clone";
  label.className   = `verdict-label ${isClone ? "clone" : "no-clone"}`;

  $("verdictType").textContent  = data.clone_type || "";
  $("verdictScore").textContent = `${pct}%`;

  // Metrics
  $("metricSimilarity").textContent   = sim.toFixed(4);
  $("metricSimilarity").style.color   = simColor(sim);
  $("metricThreshold").textContent    = threshold.toFixed(4);
  $("thresholdNote").textContent      = `Decision boundary`;

  const confMap = { "very high": 4, "high": 3, "medium": 2, "low": 1 };
  const confVal = confMap[data.confidence] || 1;
  $("metricConfidence").textContent = data.confidence || "—";
  $("metricConfidence").style.color = confVal >= 3 ? "var(--c-green)" : confVal === 2 ? "var(--c-amber)" : "var(--c-red)";

  const dots = $("confidenceDots");
  dots.innerHTML = "";
  for (let i = 0; i < 4; i++) {
    const s = document.createElement("span");
    if (i < confVal) s.className = "active";
    dots.appendChild(s);
  }

  $("metricMethod").textContent = data.method === "neural" ? "Neural" : "Heuristic";
  $("methodNote").textContent   = data.model || "";

  // Animated bar
  const bar = $("similarityBar");
  bar.style.width = "0%";
  requestAnimationFrame(() => {
    setTimeout(() => { bar.style.width = `${pct}%`; }, 50);
  });

  // Reasoning
  const reasoning = data.reasoning || {};
  $("reasoningDesc").textContent = reasoning.description || "";

  const stepsEl = $("reasoningSteps");
  stepsEl.innerHTML = "";
  (reasoning.steps || []).forEach((step, i) => {
    const li = document.createElement("li");
    li.textContent = step;
    setTimeout(() => { li.className = "done"; }, 100 + i * 80);
    stepsEl.appendChild(li);
  });

  // Heuristic breakdown
  const breakdownEl = $("heuristicBreakdown");
  const breakdown   = reasoning.breakdown || {};
  if (Object.keys(breakdown).length > 0) {
    breakdownEl.hidden = false;
    const barsEl = $("breakdownBars");
    barsEl.innerHTML = "";
    const labels = {
      token_overlap:       "Token Overlap (50%)",
      length_ratio:        "Length Ratio (20%)",
      keyword_similarity:  "Keyword Match (30%)",
    };
    for (const [key, val] of Object.entries(breakdown)) {
      const row = document.createElement("div");
      row.className = "breakdown-row";
      row.innerHTML = `
        <span class="breakdown-label">${labels[key] || key}</span>
        <div class="breakdown-bar-wrap"><div class="breakdown-bar-fill" style="width:0%"></div></div>
        <span class="breakdown-pct">${Math.round(val * 100)}%</span>
      `;
      barsEl.appendChild(row);
      setTimeout(() => {
        row.querySelector(".breakdown-bar-fill").style.width = `${Math.round(val * 100)}%`;
      }, 100);
    }
  } else {
    breakdownEl.hidden = true;
  }

  // Warning
  const warnEl = $("modelWarning");
  if (data.warning) {
    warnEl.hidden = false;
    $("warningText").textContent = data.warning;
  } else {
    warnEl.hidden = true;
  }

  showResult();
}

function simColor(sim) {
  if (sim >= 0.8) return "var(--c-green)";
  if (sim >= 0.5) return "var(--c-amber)";
  return "var(--c-red)";
}

// ── Detection ─────────────────────────────────────────────────
async function runDetection() {
  const code1 = code1El.value.trim();
  const code2 = code2El.value.trim();

  if (!code1 || !code2) {
    alert("Please enter code in both editors before analyzing.");
    return;
  }

  detectBtn.disabled = true;
  showLoading();
  startLoading();

  try {
    const res = await fetch(`${API_BASE}/api/detect`, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ code1, code2 }),
    });

    stopLoading();

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "Unknown error" }));
      showError("API Error", err.error || `HTTP ${res.status}`);
      return;
    }

    const data = await res.json();

    // Small delay so final loading step is visible
    await delay(300);
    renderResult(data);

    // Scroll to results
    resultsPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });

  } catch (err) {
    stopLoading();
    showError(
      "Connection Error",
      `Could not reach the server. Make sure the Flask app is running (python app.py). Error: ${err.message}`,
    );
  } finally {
    detectBtn.disabled = false;
  }
}

// ── Samples ───────────────────────────────────────────────────
function loadSample(idx) {
  const s = SAMPLES[idx % SAMPLES.length];
  return s;
}

function applySample1() {
  const s = loadSample(currentSampleIndex);
  code1El.value = s.code1;
  code1El.dispatchEvent(new Event("input"));
}
function applySample2() {
  const s = loadSample(currentSampleIndex);
  code2El.value = s.code2;
  currentSampleIndex = (currentSampleIndex + 1) % SAMPLES.length;
  code2El.dispatchEvent(new Event("input"));
}

// ── Utilities ─────────────────────────────────────────────────
function delay(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function pasteFromClipboard(targetEl) {
  try {
    const text = await navigator.clipboard.readText();
    targetEl.value = text;
    targetEl.dispatchEvent(new Event("input"));
  } catch {
    targetEl.focus();
    document.execCommand("paste");
  }
}

// ── Init ──────────────────────────────────────────────────────
function init() {
  setupEditor("code1", "lineNums1", "charCount1");
  setupEditor("code2", "lineNums2", "charCount2");

  detectBtn.addEventListener("click", runDetection);

  $("clearBtn1").addEventListener("click", () => {
    code1El.value = "";
    code1El.dispatchEvent(new Event("input"));
  });
  $("clearBtn2").addEventListener("click", () => {
    code2El.value = "";
    code2El.dispatchEvent(new Event("input"));
  });
  $("pasteBtn1").addEventListener("click", () => pasteFromClipboard(code1El));
  $("pasteBtn2").addEventListener("click", () => pasteFromClipboard(code2El));
  $("sampleBtn1").addEventListener("click", applySample1);
  $("sampleBtn2").addEventListener("click", applySample2);

  // Allow Ctrl+Enter to run detection
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") runDetection();
  });

  // Load status
  checkStatus();
  setInterval(checkStatus, 10000);

  // Pre-load first sample to help users get started
  const firstSample = SAMPLES[0];
  code1El.value = firstSample.code1;
  code2El.value = firstSample.code2;
  code1El.dispatchEvent(new Event("input"));
  code2El.dispatchEvent(new Event("input"));
  currentSampleIndex = 1;
}

document.addEventListener("DOMContentLoaded", init);
