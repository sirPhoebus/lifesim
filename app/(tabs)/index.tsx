import React, { useMemo, useRef, useEffect, useState, useCallback } from "react";
import { View, Text, StyleSheet, Animated, Easing, PanResponder, SafeAreaView, Pressable } from "react-native";

/**
 * Expo Router setup note:
 * If your project shows the Expo starter with tabs, you're using Expo Router.
 * Put this file's CONTENT into `app/(tabs)/index.tsx` or `app/muscle.tsx`.
 *
 * Behavior:
 * - A single muscle fiber contracts from 0→1 based on user touch.
 * - Quick stroke: instant twitch + decay.
 * - Long press: charges toward 1.0 while held; relaxes on release.
 * - Neuron: fires at user-set interval; each spike produces a brief twitch that RELAXES immediately after.
 * - Left end is a FIXED JOINT. Contraction shortens from the RIGHT ONLY (left stays attached).
 * - Controls: **Max compression**, **Activation gain**, **Baseline (Point B)**, **Curve (γ)**,
 *             and NEW **Min length %** (target minimum fiber length as a % of track) with dynamic geometry.
 */

// --- Pure helpers (testable) ---
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const clampIntensity = (i: number) => Math.max(0.25, Math.min(1, i));
const computeDecayDuration = (base: number) => Math.max(200, 600 * clamp01(base || 0));
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
// Box–Muller transform for standard normal
const randn = () => {
  let u = 0, v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
};
// Twitch timing derived from amplitude
const computeTwitchTiming = (a: number) => {
  const amp = clamp01(a || 0);
  const rise = Math.max(40, Math.floor(120 * amp)); // 40–120ms
  const hold = 30; // brief hold
  const decay = computeDecayDuration(amp); // 200–600ms
  return { rise, hold, decay };
};

// Fixed joint on the left (pixel inset in the track)
const ANCHOR_LEFT = 8; // px
const RIGHT_MIN = 8; // px at rest
const RIGHT_MAX = 26; // legacy px limit (used in static tests)

// Static mapping (kept for tests/back-compat)
const computeRightInset = (a: number, compression: number = 1) => {
  const c = clamp01(compression);
  const span = (RIGHT_MAX - RIGHT_MIN) * c;
  return RIGHT_MIN + span * clamp01(a);
};

// Dynamic mapping based on measured track width and a minimum length ratio
// Returns the right inset allowing the fiber (left fixed at ANCHOR_LEFT) to reach the desired min length ratio
const computeRightInsetDynamic = (
  activation: number,
  compression: number,
  trackWidth: number,
  anchorLeft: number,
  rightMin: number,
  minLenRatio: number
) => {
  const A = clamp01(activation);
  const c = clamp01(compression);
  const w = Math.max(0, trackWidth);
  const rmin = Math.max(0, rightMin);
  const L = Math.max(0, anchorLeft);
  const minRatio = clamp01(minLenRatio);
  // Inner length at full relaxation ≈ w - L - rmin
  const innerRelaxed = Math.max(0, w - L - rmin);
  const minLengthPx = innerRelaxed * minRatio; // target min length (e.g., 0.5 → half of relaxed length)
  const maxRightInset = Math.max(rmin, w - L - minLengthPx); // upper bound of right inset
  const span = Math.max(0, maxRightInset - rmin) * c; // compression scales span
  return rmin + span * A;
};

// Map raw activation (0..1) and user controls → effective amplitude (0..1)
// baseline = Point B (starting level). gain stretches toward max. gamma curves the response.
const mapActivation = (a: number, baseline: number, gain: number, gamma: number) => {
  const A = clamp01(a);
  const b = clamp01(baseline);
  const g = Math.max(0, gain);
  const gm = Math.max(0.1, gamma); // avoid 0
  const curved = Math.pow(A, gm); // nonlinearity
  const towardMax = Math.min(1, curved * g); // amplify
  // blend from baseline toward 1 by the amplified activation
  const eff = b + (1 - b) * towardMax;
  return clamp01(eff);
};

// Provide a safe __DEV__ guard for non-Metro environments
const __DEV__SAFE__: boolean = typeof __DEV__ !== "undefined" ? __DEV__ : false;

export default function Index() {
  // Animated contraction value in [0,1]
  const contraction = useRef(new Animated.Value(0)).current;
  const chargingAnim = useRef<Animated.CompositeAnimation | null>(null);
  const decayAnim = useRef<Animated.CompositeAnimation | null>(null);
  const quickStrokeHoldTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const neuronSeq = useRef<Animated.CompositeAnimation | null>(null);

  // Touch state — when user is interacting, we ignore neuron ticks
  const isTouching = useRef(false);

  // Keep a **state** value in sync for UI text and any logic that must re-render.
  const [contractionValue, setContractionValue] = useState<number>(0);
  useEffect(() => {
    const id = contraction.addListener(({ value }) => {
      setContractionValue(value);
    });
    return () => contraction.removeListener(id);
  }, [contraction]);

  // Track geometry (for dynamic right-inset range)
  const [trackWidth, setTrackWidth] = useState<number>(0);

  // Helper: stop any running animations/timeouts (except neuron sequence unless asked)
  const stopAll = useCallback((opts?: { keepNeuron?: boolean }) => {
    if (chargingAnim.current && typeof chargingAnim.current.stop === "function") chargingAnim.current.stop();
    if (decayAnim.current && typeof decayAnim.current.stop === "function") decayAnim.current.stop();
    if (!opts?.keepNeuron && neuronSeq.current && typeof neuronSeq.current.stop === "function") neuronSeq.current.stop();
    if (quickStrokeHoldTimeout.current) {
      clearTimeout(quickStrokeHoldTimeout.current);
      quickStrokeHoldTimeout.current = null;
    }
  }, []);

  const startCharge = useCallback(() => {
    stopAll({ keepNeuron: true });
    chargingAnim.current = Animated.timing(contraction, {
      toValue: 1,
      duration: 700, // time to reach max on sustained press
      easing: Easing.out(Easing.quad),
      useNativeDriver: false,
    });
    chargingAnim.current.start();
  }, [contraction, stopAll]);

  const startDecay = useCallback(
    (fromValue: number | null = null) => {
      stopAll({ keepNeuron: true });
      let base = contractionValue;
      if (typeof fromValue === "number") base = fromValue;
      const duration = computeDecayDuration(base);
      decayAnim.current = Animated.timing(contraction, {
        toValue: 0,
        duration,
        easing: Easing.inOut(Easing.cubic),
        useNativeDriver: false,
      });
      decayAnim.current.start();
    },
    [contraction, contractionValue, stopAll]
  );

  const quickStroke = useCallback(
    (intensity: number = 1) => {
      // Instant pop to a high contraction, brief hold, then decay
      stopAll({ keepNeuron: true });
      const clamped = clampIntensity(intensity);
      Animated.timing(contraction, {
        toValue: clamped,
        duration: 90,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: false,
      }).start(() => {
        quickStrokeHoldTimeout.current = setTimeout(() => startDecay(clamped), 120);
      });
    },
    [contraction, startDecay, stopAll]
  );

  // PanResponder: detects quick strokes via velocity; long-press via grant/terminate/release
  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) + Math.abs(g.dy) > 2,
        onPanResponderGrant: () => {
          isTouching.current = true;
          startCharge();
        },
        onPanResponderMove: (_, gesture) => {
          const v = Math.hypot(gesture.vx, gesture.vy);
          if (v > 1.2) {
            const intensity = Math.min(1, 0.5 + (v - 1.2) * 0.4);
            quickStroke(intensity);
          }
        },
        onPanResponderRelease: () => {
          isTouching.current = false;
          startDecay();
        },
        onPanResponderTerminate: () => {
          isTouching.current = false;
          startDecay();
        },
      }),
    [quickStroke, startCharge, startDecay]
  );

  // --- Neuron firing (twitch + automatic relaxation) ---
  const [neuronEnabled, setNeuronEnabled] = useState<boolean>(false);
  const [intervalSec, setIntervalSec] = useState<number>(2);
  const [lastNeuronOut, setLastNeuronOut] = useState<number>(0);
  const intervalIdRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const clearNeuronInterval = useCallback(() => {
    if (intervalIdRef.current) {
      clearInterval(intervalIdRef.current);
      intervalIdRef.current = null;
    }
  }, []);

  const neuronTwitch = useCallback(
    (amp: number) => {
      if (isTouching.current) return; // don't override user input
      const a = clamp01(amp);
      const { rise, hold, decay } = computeTwitchTiming(a);
      if (neuronSeq.current && typeof neuronSeq.current.stop === "function") neuronSeq.current.stop();
      neuronSeq.current = Animated.sequence([
        Animated.timing(contraction, { toValue: a, duration: rise, easing: Easing.out(Easing.cubic), useNativeDriver: false }),
        Animated.delay(hold),
        Animated.timing(contraction, { toValue: 0, duration: decay, easing: Easing.in(Easing.cubic), useNativeDriver: false }),
      ]);
      neuronSeq.current.start();
    },
    [contraction]
  );

  useEffect(() => {
    clearNeuronInterval();
    if (!neuronEnabled) return;
    const ms = Math.max(200, Math.floor(intervalSec * 1000));
    intervalIdRef.current = setInterval(() => {
      const k = 1.2; // sigmoid gain
      const out = sigmoid(k * randn());
      setLastNeuronOut(out);
      neuronTwitch(out);
    }, ms);
    return clearNeuronInterval;
  }, [neuronEnabled, intervalSec, clearNeuronInterval, neuronTwitch]);

  // --- Fiber movement controls ---
  const [compression, setCompression] = useState<number>(1.0); // span multiplier (0..1)
  const [gain, setGain] = useState<number>(2.0); // more aggressive by default
  const [baseline, setBaseline] = useState<number>(0.0); // point B (starting level)
  const [gamma, setGamma] = useState<number>(0.8); // boost low activations a bit
  const [minLenRatio, setMinLenRatio] = useState<number>(0.5); // TARGET min length = 50% of relaxed

  const compressionPct = Math.round(compression * 100);
  const gainX10 = Math.round(gain * 10) / 10;
  const gammaX10 = Math.round(gamma * 10) / 10;
  const baselinePct = Math.round(baseline * 100);
  const minLenPct = Math.round(minLenRatio * 100);

  // Derived effective amplitude & right inset (use state value for smooth UI driven by animation listener)
  const effAmp = mapActivation(contractionValue, baseline, gain, gamma);
  const rightInsetNumber = computeRightInsetDynamic(effAmp, compression, trackWidth, ANCHOR_LEFT, RIGHT_MIN, minLenRatio);

  // Visuals (color/height still driven by Animated for smoothness)
  const fiberHeight = contraction.interpolate({ inputRange: [0, 1], outputRange: [22, 32] });
  const fiberColor = contraction.interpolate({ inputRange: [0, 1], outputRange: ["rgb(220,220,230)", "rgb(255,105,97)"] }) as unknown as string;
  const highlightOpacity = contraction.interpolate({ inputRange: [0, 1], outputRange: [0.15, 0.5] });

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.container} {...(panResponder as any).panHandlers}>
        <Text style={styles.title}>Muscle Fiber</Text>

        <View style={styles.controls}>
          <View style={styles.row}><Text style={styles.section}>Neuron</Text></View>
          <View style={styles.row}>
            <Text style={styles.label}>Auto-fire</Text>
            <Pressable onPress={() => setNeuronEnabled((v) => !v)} style={[styles.button, neuronEnabled ? styles.btnOn : styles.btnOff]}>
              <Text style={styles.buttonText}>{neuronEnabled ? "Stop" : "Start"}</Text>
            </Pressable>
          </View>
          <View style={styles.row}> 
            <Text style={styles.label}>Interval</Text>
            <View style={styles.stepper}>
              <Pressable onPress={() => setIntervalSec((s) => Math.max(0.2, parseFloat((s - 0.2).toFixed(1))))} style={styles.stepBtn}><Text style={styles.stepText}>−</Text></Pressable>
              <Text style={styles.intervalText}>{intervalSec.toFixed(1)}s</Text>
              <Pressable onPress={() => setIntervalSec((s) => Math.min(5, parseFloat((s + 0.2).toFixed(1))))} style={styles.stepBtn}><Text style={styles.stepText}>＋</Text></Pressable>
            </View>
          </View>

          <View style={styles.row}><Text style={styles.section}>Movement Mapping</Text></View>
          {/* Max compression (span multiplier) */}
          <View style={styles.row}>
            <Text style={styles.label}>Max compression (span)</Text>
            <View style={styles.stepper}>
              <Pressable onPress={() => setCompression((c) => Math.max(0.1, parseFloat((c - 0.05).toFixed(2))))} style={styles.stepBtn}><Text style={styles.stepText}>−</Text></Pressable>
              <Text style={styles.intervalText}>{compressionPct}%</Text>
              <Pressable onPress={() => setCompression((c) => Math.min(1, parseFloat((c + 0.05).toFixed(2))))} style={styles.stepBtn}><Text style={styles.stepText}>＋</Text></Pressable>
            </View>
          </View>
          {/* Min length ratio (geometry target) */}
          <View style={styles.row}>
            <Text style={styles.label}>Min length</Text>
            <View style={styles.stepper}>
              <Pressable onPress={() => setMinLenRatio((m) => Math.max(0.2, parseFloat((m - 0.05).toFixed(2))))} style={styles.stepBtn}><Text style={styles.stepText}>−</Text></Pressable>
              <Text style={styles.intervalText}>{minLenPct}%</Text>
              <Pressable onPress={() => setMinLenRatio((m) => Math.min(0.9, parseFloat((m + 0.05).toFixed(2))))} style={styles.stepBtn}><Text style={styles.stepText}>＋</Text></Pressable>
            </View>
          </View>
          {/* Gain */}
          <View style={styles.row}>
            <Text style={styles.label}>Activation gain</Text>
            <View style={styles.stepper}>
              <Pressable onPress={() => setGain((g) => Math.max(0.2, parseFloat((g - 0.1).toFixed(1))))} style={styles.stepBtn}><Text style={styles.stepText}>−</Text></Pressable>
              <Text style={styles.intervalText}>{gainX10.toFixed(1)}×</Text>
              <Pressable onPress={() => setGain((g) => Math.min(3, parseFloat((g + 0.1).toFixed(1))))} style={styles.stepBtn}><Text style={styles.stepText}>＋</Text></Pressable>
            </View>
          </View>
          {/* Baseline / Point B */}
          <View style={styles.row}>
            <Text style={styles.label}>Baseline (Point B)</Text>
            <View style={styles.stepper}>
              <Pressable onPress={() => setBaseline((b) => Math.max(0, parseFloat((b - 0.05).toFixed(2))))} style={styles.stepBtn}><Text style={styles.stepText}>−</Text></Pressable>
              <Text style={styles.intervalText}>{baselinePct}%</Text>
              <Pressable onPress={() => setBaseline((b) => Math.min(0.9, parseFloat((b + 0.05).toFixed(2))))} style={styles.stepBtn}><Text style={styles.stepText}>＋</Text></Pressable>
            </View>
          </View>
          {/* Curve */}
          <View style={styles.row}>
            <Text style={styles.label}>Curve (γ)</Text>
            <View style={styles.stepper}>
              <Pressable onPress={() => setGamma((x) => Math.max(0.5, parseFloat((x - 0.1).toFixed(1))))} style={styles.stepBtn}><Text style={styles.stepText}>−</Text></Pressable>
              <Text style={styles.intervalText}>{gammaX10.toFixed(1)}</Text>
              <Pressable onPress={() => setGamma((x) => Math.min(3, parseFloat((x + 0.1).toFixed(1))))} style={styles.stepBtn}><Text style={styles.stepText}>＋</Text></Pressable>
            </View>
          </View>

          <View style={styles.row}>
            <Text style={styles.label}>Neuron out</Text>
            <Text style={styles.valueMono}>{lastNeuronOut.toFixed(2)} → eff {effAmp.toFixed(2)}</Text>
          </View>
        </View>

        <View style={styles.playArea}>
          {/* Track / bed */}
          <View style={styles.track} onLayout={(e) => setTrackWidth(e.nativeEvent.layout.width)}>
            {/* Z-lines */}
            <View style={[styles.zline, { left: ANCHOR_LEFT }]} />
            <View style={[styles.zline, { right: rightInsetNumber }]} />

            {/* Fiber: left anchored, right pulled inward by changing `right` inset */}
            <Animated.View
              style={[
                styles.fiber,
                {
                  left: ANCHOR_LEFT,
                  right: rightInsetNumber,
                  height: fiberHeight as any,
                  backgroundColor: fiberColor as any,
                },
              ]}
            >
              <Animated.View style={[styles.highlight, { opacity: highlightOpacity as any }]} />
            </Animated.View>
          </View>
        </View>

        <View style={styles.readoutRow}>
          <Text style={styles.readoutLabel}>Contraction</Text>
          <Animated.Text
            style={[styles.readoutValue, { color: (contraction.interpolate({ inputRange: [0, 1], outputRange: ["#6b7280", "#ef4444"] }) as unknown) as string }]}
          >
            {contractionValue.toFixed(2)}
          </Animated.Text>
        </View>

        <Text style={styles.tip}>Use Min length=50% + higher gain/compression to let the fiber reach half-length at max activation.</Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#0b1020" },
  container: { flex: 1, paddingHorizontal: 20, paddingTop: 24, alignItems: "center", gap: 12 },
  title: { fontSize: 22, color: "#e5e7eb", fontWeight: "600", letterSpacing: 0.5 },
  controls: { width: "100%", gap: 8, marginTop: 4 },
  section: { color: "#94a3b8", fontWeight: "700" },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  label: { color: "#cbd5e1", fontSize: 14 },
  valueMono: { color: "#e5e7eb", fontVariant: ["tabular-nums"], fontSize: 14 },
  button: { paddingVertical: 8, paddingHorizontal: 14, borderRadius: 12, borderWidth: 1 },
  btnOn: { backgroundColor: "#0f2a1b", borderColor: "#14532d" },
  btnOff: { backgroundColor: "#1f2937", borderColor: "#334155" },
  buttonText: { color: "#e5e7eb", fontWeight: "600" },
  stepper: { flexDirection: "row", alignItems: "center", gap: 8 },
  stepBtn: { width: 32, height: 32, borderRadius: 8, backgroundColor: "#111827", alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "#374151" },
  stepText: { color: "#e5e7eb", fontSize: 16, fontWeight: "700" },
  intervalText: { color: "#e5e7eb", width: 92, textAlign: "center", fontVariant: ["tabular-nums"], fontSize: 14 },
  playArea: { flex: 1, width: "100%", justifyContent: "center", alignItems: "center" },
  track: { width: "100%", height: 160, borderRadius: 20, backgroundColor: "#0f1a36", borderWidth: 1, borderColor: "#1f2a4a", alignItems: "stretch", justifyContent: "center", overflow: "hidden" },
  fiber: { position: "absolute", borderRadius: 999, shadowColor: "#000", shadowOpacity: 0.2, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, alignItems: "center", justifyContent: "center" },
  highlight: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, borderRadius: 999, backgroundColor: "white" },
  zline: { position: "absolute", width: 2, top: 36, bottom: 36, borderRadius: 2, backgroundColor: "#334155" },
  readoutRow: { flexDirection: "row", gap: 8, alignItems: "baseline" },
  readoutLabel: { color: "#94a3b8", fontSize: 14, letterSpacing: 0.3 },
  readoutValue: { fontVariant: ["tabular-nums"], fontSize: 18, fontWeight: "700" },
  tip: { color: "#64748b", fontSize: 13 },
});

// --- Lightweight runtime tests (run only in dev or when __DEV__ is undefined but we explicitly enable) ---
if (__DEV__SAFE__) {
  const near = (a: number, b: number, eps: number = 1e-6) => Math.abs(a - b) <= eps;
  const in01 = (x: number) => x > 0 && x < 1;
  const tests = [
    // Existing tests
    { name: "clampIntensity below min", run: () => clampIntensity(0.01), expect: 0.25 },
    { name: "clampIntensity within range", run: () => clampIntensity(0.7), expect: 0.7 },
    { name: "clampIntensity above max", run: () => clampIntensity(5), expect: 1 },
    { name: "computeDecayDuration lower bound", run: () => computeDecayDuration(0), expect: 200 },
    { name: "computeDecayDuration scales", run: () => computeDecayDuration(1), expect: 600 },
    { name: "computeDecayDuration clamps input", run: () => computeDecayDuration(10), expect: 600 },
    // Neuron helpers
    { name: "sigmoid(0) = 0.5", run: () => sigmoid(0), expect: 0.5 },
    { name: "sigmoid monotonicity sample", run: () => Number(sigmoid(2) > sigmoid(1)), expect: 1 },
    { name: "sigmoid range (random sample)", run: () => (in01(sigmoid(randn())) ? 1 : 0), expect: 1 },
    // Static right inset mapping (legacy)
    { name: "computeRightInset(0,1) = RIGHT_MIN", run: () => computeRightInset(0, 1), expect: RIGHT_MIN },
    { name: "computeRightInset(1,1) = RIGHT_MAX", run: () => computeRightInset(1, 1), expect: RIGHT_MAX },
    // Dynamic geometry tests
    { name: "dynamic right inset half-length", run: () => {
        // Track 300px, anchor 8, rightMin 8 → relaxed inner = 284
        // minLenRatio 0.5 → target min length = 142 → maxRightInset = 300 - 8 - 142 = 150
        const r = computeRightInsetDynamic(1, 1, 300, 8, 8, 0.5);
        return Number(near(r, 150));
      }, expect: 1 },
    { name: "dynamic respects compression 0.5", run: () => {
        const r = computeRightInsetDynamic(1, 0.5, 300, 8, 8, 0.5);
        return Number(near(r, 79)); // 150 span from 8→150 is 142; half span ≈ 8 + 71 ≈ 79
      }, expect: 1 },
  ];

  const results = tests.map((t) => {
    const got = t.run();
    const pass = typeof t.expect === 'number' && t.expect === 1 ? got === 1 : near(got as any, t.expect as any);
    return { name: t.name, pass, got, expected: t.expect };
  });
  const failed = results.filter((r) => !r.pass);
  if (failed.length) {
    console.error("[MuscleFiber Tests] FAIL", failed);
  } else {
    console.log("[MuscleFiber Tests] PASS", results);
  }
}
