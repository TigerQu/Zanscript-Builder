// Shared by the Multi-Track preview and the offline Analyzer. This is an analysis
// projection only. Never combine the actual hardware slices or rewrite input rows.
(function (global) {
  "use strict";

  function tap(phase) {
    const m = /^S(\d+)_((?:[A-Z0-9_.]+_)?VU[0-3])$/i.exec(phase || "");
    if (!m || /(?:^|_)(?:RAMP|AUD|PPI|FLASH|\d+HZ)(?:_|$)/i.test(m[2])) return null;
    return { sequence: Number(m[1]), signature: m[2].toUpperCase() };
  }

  function adjacent(a, b, binSec) {
    if (a.trial !== b.trial || b.timeBin !== a.timeBin + 1) return false;
    // Hardware logs include a small scheduling delay. Reject gaps and clock resets.
    const dt = b.runtime - a.runtime;
    return dt > 0 && Math.abs(dt - binSec) <= binSec * 0.12;
  }

  function detect(rows, binSec) {
    const trains = [];
    let last = null, start = 0, tapCount = 0;
    for (let i = 0; i <= rows.length; i++) {
      const row = rows[i];
      const cur = row && tap(row.phase);
      // A repeated label spanning several bins describes a single longer phase.
      const single = cur && row.phase !== rows[i - 1]?.phase && row.phase !== rows[i + 1]?.phase;
      const continues = single && last && cur.signature === last.signature &&
        cur.sequence === last.sequence + 1 && adjacent(rows[i - 1], row, binSec);
      if (!continues) {
        if (last && i - start >= 2) {
          const id = trains.length + 1;
          trains.push({
            id, start, end: i - 1, count: i - start,
            phase: "T" + String(id).padStart(2, "0") + "_" + last.signature
          });
        }
        start = i;
      }
      if (single) tapCount++;
      last = single ? cur : null;
    }
    return { trains, trainCount: trains.length, tapCount };
  }

  function fromSlices(slices) {
    return detect(slices.map((sl, i) => ({
      phase: sl.bins === 1 && sl.vibTrigger ? sl.csvTag : "",
      runtime: i, timeBin: i + 1
    })), 1);
  }

  // Assign IDs on the complete recording so trimming cannot create a new onset.
  function project(parsed, trimmed, binSec, opts) {
    const found = detect(parsed.rows, binSec);
    if (!found.trainCount) return { rows: trimmed, vibration: null };
    const requested = opts.vibrationMode;
    const preference = opts.context?.vibrationMode;
    const manual = requested === "trains" || requested === "taps";
    const builder = preference === "trains" || preference === "taps";
    const mode = manual ? requested : (builder ? preference : "trains");
    const metric = mode === "trains" && opts.vibrationMetric === "peak" ? "peak" : "mean";
    const first = trimmed[0].index, last = trimmed[trimmed.length - 1].index;
    const byRow = Object.create(null);
    let partialCount = 0, minTaps = Infinity, maxTaps = 0;
    for (const train of found.trains) {
      minTaps = Math.min(minTaps, train.count);
      maxTaps = Math.max(maxTaps, train.count);
      const partial = mode === "trains" && train.start <= last && train.end >= first &&
        (train.start < first || train.end > last);
      if (partial) partialCount++;
      for (let i = train.start; i <= train.end; i++) {
        const phase = mode === "trains" ? (partial ? "Partial " : "") + train.phase : parsed.rows[i].phase;
        byRow[i] = { phase, trainId: train.id, tap: i - train.start + 1, count: train.count, partial };
      }
    }
    const rows = mode === "trains" ? trimmed.map(row => {
      const label = byRow[row.index];
      return label ? { ...row, phase: label.phase } : row;
    }) : trimmed;
    return {
      rows,
      vibration: {
        mode, metric, source: manual ? "manual" : (builder ? "builder" : "csv"),
        trainCount: found.trainCount, tapCount: found.tapCount, minTaps, maxTaps,
        partialCount, byRow, events: [], eventCount: 0, trainBins: 0
      }
    };
  }

  global.ZANTIKS_VIBRATION = { detect, fromSlices, project, adjacent };
})(typeof window !== "undefined" ? window : globalThis);
