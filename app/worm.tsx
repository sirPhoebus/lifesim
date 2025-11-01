import React, { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { View, Text, StyleSheet, Animated, Easing, SafeAreaView, Pressable, ScrollView } from "react-native";

/**
 * Worm Prototype — multi-fiber (≈100) with one neuron per fiber
 * - Left end fixed (attachment); right end shortens per activation
 * - Neuron per fiber: σ(k·N(0,1)) → twitch (rise/hold/decay → relax)
 * - Global UI controls: interval, compression (span), min length %, activation gain, baseline (Point B), curve (γ)
 * - Inspired by annelid/c. elegans like segmental longitudinal fibers (simplified)
 *
 * Add this file as `app/worm.tsx` (Expo Router). Optionally add a tab entry in app/(tabs)/_layout.tsx
 */

// --- Helpers ---
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
const randn = () => {
  let u = 0, v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
};
const computeDecayDuration = (base: number) => Math.max(120, 520 * clamp01(base || 0)); // a bit faster for worm
const computeTwitchTiming = (a: number) => {
  const amp = clamp01(a || 0);
  const rise = Math.max(30, Math.floor(90 * amp)); // faster twitch
  const hold = 20;
  const decay = computeDecayDuration(amp);
  return { rise, hold, decay };
};

// Geometry constants (px)
const ANCHOR_LEFT = 6;
const RIGHT_MIN = 6;

// Given relaxed inner length (trackWidth - left - rightMin), target min ratio and compression span,
// return right inset for a given effective amplitude [0,1]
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
  const innerRelaxed = Math.max(0, w - L - rmin);
  const minLengthPx = innerRelaxed * minRatio;
  const maxRightInset = Math.max(rmin, w - L - minLengthPx); // geometry cap for half-length etc.
  const span = Math.max(0, maxRightInset - rmin) * c;
  return rmin + span * A;
};

// Map raw activation (0..1) and user controls → effective amplitude (0..1)
const mapActivation = (a: number, baseline: number, gain: number, gamma: number) => {
  const A = clamp01(a);
  const b = clamp01(baseline);
  const g = Math.max(0, gain);
  const gm = Math.max(0.1, gamma);
  const curved = Math.pow(A, gm);
  const towardMax = Math.min(1, curved * g);
  const eff = b + (1 - b) * towardMax;
  return clamp01(eff);
};

// Fiber model for worm
type Fiber = {
  value: Animated.Value;
  seq: Animated.CompositeAnimation | null;
};

export default function Worm() {
  // --- UI state (global controls applied to every fiber/neuron) ---
  const [neuronEnabled, setNeuronEnabled] = useState<boolean>(true);
  const [intervalSec, setIntervalSec] = useState<number>(1.2); // faster cadence by default
  const [compression, setCompression] = useState<number>(1.0); // 0..1 span multiplier
  const [minLenRatio, setMinLenRatio] = useState<number>(0.5); // 50% target minimum length
  const [gain, setGain] = useState<number>(2.2);
  const [baseline, setBaseline] = useState<number>(0.05);
  const [gamma, setGamma] = useState<number>(0.8);
  const [kGain, setKGain] = useState<number>(1.3); // neuron noise gain for variety

  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Build ~100 fibers
  const FIBERS = 100;
  const fibersRef = useRef<Fiber[]>([]);
  if (fibersRef.current.length !== FIBERS) {
    fibersRef.current = Array.from({ length: FIBERS }, () => ({ value: new Animated.Value(0), seq: null }));
  }

  // Track width shared by rows (each row is same layout). Use first measurement.
  const [trackWidth, setTrackWidth] = useState<number>(0);

  // Per-tick neuron update for all fibers (vectorized style)
  const tickNeurons = useCallback(() => {
    if (!neuronEnabled || trackWidth <= 0) return;
    const k = kGain;
    fibersRef.current.forEach((f) => {
      // draw independent neuron output
      const out = sigmoid(k * randn());
      const { rise, hold, decay } = computeTwitchTiming(out);
      // cancel running twitch
      if (f.seq && typeof f.seq.stop === "function") f.seq.stop();
      // twitch sequence on this fiber value
      f.seq = Animated.sequence([
        Animated.timing(f.value, { toValue: out, duration: rise, easing: Easing.out(Easing.cubic), useNativeDriver: false }),
        Animated.delay(hold),
        Animated.timing(f.value, { toValue: 0, duration: decay, easing: Easing.in(Easing.cubic), useNativeDriver: false }),
      ]);
      f.seq.start();
    });
  }, [neuronEnabled, trackWidth, kGain]);

  // Interval driver
  useEffect(() => {
    if (intervalRef.current) { clearInterval(intervalRef.current); intervalRef.current = null; }
    if (!neuronEnabled) return;
    const ms = Math.max(120, Math.floor(intervalSec * 1000));
    intervalRef.current = setInterval(tickNeurons, ms);
    return () => { if (intervalRef.current) clearInterval(intervalRef.current); };
  }, [neuronEnabled, intervalSec, tickNeurons]);

  // Derived right inset calculator given Animated value
  const rightInsetFor = useCallback((val: number) => {
    const eff = mapActivation(val, baseline, gain, gamma);
    return computeRightInsetDynamic(eff, compression, trackWidth, ANCHOR_LEFT, RIGHT_MIN, minLenRatio);
  }, [baseline, gain, gamma, compression, trackWidth, minLenRatio]);

  // Row renderer
  const Row: React.FC<{ idx: number }> = ({ idx }) => {
    const fiber = fibersRef.current[idx];
    const [val, setVal] = useState(0);
    useEffect(() => {
      const id = fiber.value.addListener(({ value }) => setVal(value));
      return () => fiber.value.removeListener(id);
    }, [fiber.value]);

    const rightInset = rightInsetFor(val);

    // Height & color from activation for a living feel
    const height = fiber.value.interpolate({ inputRange: [0, 1], outputRange: [14, 24] });
    const color = fiber.value.interpolate({ inputRange: [0, 1], outputRange: ["rgb(210,220,230)", "rgb(255,120,110)"] }) as any;
    const highlight = fiber.value.interpolate({ inputRange: [0, 1], outputRange: [0.12, 0.45] });

    return (
      <View style={styles.rowTrack} onLayout={(e) => { if (trackWidth === 0) setTrackWidth(e.nativeEvent.layout.width); }}>
        {/* dorsal/ventral longitudinal fiber strip */}
        <View style={[styles.zline, { left: ANCHOR_LEFT }]} />
        <View style={[styles.zline, { right: rightInset }]} />
        <Animated.View style={[styles.fiber, { left: ANCHOR_LEFT, right: rightInset, height, backgroundColor: color }]}>
          <Animated.View style={[styles.highlight, { opacity: highlight }]} />
        </Animated.View>
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.container}>
        <Text style={styles.title}>Worm — 100 Fibers (1 neuron → 1 fiber)</Text>

        {/* Controls */}
        <View style={styles.controls}>
          <View style={styles.rowCtrl}><Text style={styles.section}>Neurons</Text></View>
          <View style={styles.rowCtrl}>
            <Text style={styles.label}>Auto-fire</Text>
            <Pressable onPress={() => setNeuronEnabled((v) => !v)} style={[styles.button, neuronEnabled ? styles.btnOn : styles.btnOff]}>
              <Text style={styles.buttonText}>{neuronEnabled ? "Stop" : "Start"}</Text>
            </Pressable>
          </View>
          <View style={styles.rowCtrl}>
            <Text style={styles.label}>Interval</Text>
            <View style={styles.stepper}>
              <Pressable onPress={() => setIntervalSec((s) => Math.max(0.1, parseFloat((s - 0.1).toFixed(1))))} style={styles.stepBtn}><Text style={styles.stepText}>−</Text></Pressable>
              <Text style={styles.intervalText}>{intervalSec.toFixed(1)}s</Text>
              <Pressable onPress={() => setIntervalSec((s) => Math.min(5, parseFloat((s + 0.1).toFixed(1))))} style={styles.stepBtn}><Text style={styles.stepText}>＋</Text></Pressable>
            </View>
          </View>

          <View style={styles.rowCtrl}><Text style={styles.section}>Movement Mapping</Text></View>
          <View style={styles.rowCtrl}>
            <Text style={styles.label}>Max compression (span)</Text>
            <View style={styles.stepper}>
              <Pressable onPress={() => setCompression((c) => Math.max(0.1, parseFloat((c - 0.05).toFixed(2))))} style={styles.stepBtn}><Text style={styles.stepText}>−</Text></Pressable>
              <Text style={styles.intervalText}>{Math.round(compression*100)}%</Text>
              <Pressable onPress={() => setCompression((c) => Math.min(1, parseFloat((c + 0.05).toFixed(2))))} style={styles.stepBtn}><Text style={styles.stepText}>＋</Text></Pressable>
            </View>
          </View>
          <View style={styles.rowCtrl}>
            <Text style={styles.label}>Min length</Text>
            <View style={styles.stepper}>
              <Pressable onPress={() => setMinLenRatio((m) => Math.max(0.2, parseFloat((m - 0.05).toFixed(2))))} style={styles.stepBtn}><Text style={styles.stepText}>−</Text></Pressable>
              <Text style={styles.intervalText}>{Math.round(minLenRatio*100)}%</Text>
              <Pressable onPress={() => setMinLenRatio((m) => Math.min(0.9, parseFloat((m + 0.05).toFixed(2))))} style={styles.stepBtn}><Text style={styles.stepText}>＋</Text></Pressable>
            </View>
          </View>
          <View style={styles.rowCtrl}>
            <Text style={styles.label}>Activation gain</Text>
            <View style={styles.stepper}>
              <Pressable onPress={() => setGain((g) => Math.max(0.2, parseFloat((g - 0.1).toFixed(1))))} style={styles.stepBtn}><Text style={styles.stepText}>−</Text></Pressable>
              <Text style={styles.intervalText}>{gain.toFixed(1)}×</Text>
              <Pressable onPress={() => setGain((g) => Math.min(3, parseFloat((g + 0.1).toFixed(1))))} style={styles.stepBtn}><Text style={styles.stepText}>＋</Text></Pressable>
            </View>
          </View>
          <View style={styles.rowCtrl}>
            <Text style={styles.label}>Baseline (Point B)</Text>
            <View style={styles.stepper}>
              <Pressable onPress={() => setBaseline((b) => Math.max(0, parseFloat((b - 0.05).toFixed(2))))} style={styles.stepBtn}><Text style={styles.stepText}>−</Text></Pressable>
              <Text style={styles.intervalText}>{Math.round(baseline*100)}%</Text>
              <Pressable onPress={() => setBaseline((b) => Math.min(0.9, parseFloat((b + 0.05).toFixed(2))))} style={styles.stepBtn}><Text style={styles.stepText}>＋</Text></Pressable>
            </View>
          </View>
          <View style={styles.rowCtrl}>
            <Text style={styles.label}>Curve (γ)</Text>
            <View style={styles.stepper}>
              <Pressable onPress={() => setGamma((x) => Math.max(0.5, parseFloat((x - 0.1).toFixed(1))))} style={styles.stepBtn}><Text style={styles.stepText}>−</Text></Pressable>
              <Text style={styles.intervalText}>{gamma.toFixed(1)}</Text>
              <Pressable onPress={() => setGamma((x) => Math.min(3, parseFloat((x + 0.1).toFixed(1))))} style={styles.stepBtn}><Text style={styles.stepText}>＋</Text></Pressable>
            </View>
          </View>
          <View style={styles.rowCtrl}>
            <Text style={styles.label}>Neuron noise gain (k)</Text>
            <View style={styles.stepper}>
              <Pressable onPress={() => setKGain((x) => Math.max(0.5, parseFloat((x - 0.1).toFixed(1))))} style={styles.stepBtn}><Text style={styles.stepText}>−</Text></Pressable>
              <Text style={styles.intervalText}>{kGain.toFixed(1)}</Text>
              <Pressable onPress={() => setKGain((x) => Math.min(3, parseFloat((x + 0.1).toFixed(1))))} style={styles.stepBtn}><Text style={styles.stepText}>＋</Text></Pressable>
            </View>
          </View>
        </View>

        {/* Body */}
        <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
          {Array.from({ length: FIBERS }, (_, i) => (
            <Row key={i} idx={i} />
          ))}
        </ScrollView>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#0b1020" },
  container: { flex: 1, paddingHorizontal: 16, paddingTop: 18, gap: 10 },
  title: { fontSize: 18, color: "#e5e7eb", fontWeight: "600" },
  controls: { gap: 6 },
  section: { color: "#94a3b8", fontWeight: "700" },
  rowCtrl: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  label: { color: "#cbd5e1", fontSize: 13 },
  button: { paddingVertical: 6, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1 },
  btnOn: { backgroundColor: "#0f2a1b", borderColor: "#14532d" },
  btnOff: { backgroundColor: "#1f2937", borderColor: "#334155" },
  buttonText: { color: "#e5e7eb", fontWeight: "600" },
  stepper: { flexDirection: "row", alignItems: "center", gap: 8 },
  stepBtn: { width: 28, height: 28, borderRadius: 8, backgroundColor: "#111827", alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "#374151" },
  stepText: { color: "#e5e7eb", fontSize: 16, fontWeight: "700" },
  intervalText: { color: "#e5e7eb", width: 84, textAlign: "center", fontVariant: ["tabular-nums"], fontSize: 13 },
  body: { flex: 1 },
  bodyContent: { paddingVertical: 8, gap: 6 },
  rowTrack: { height: 18, borderRadius: 10, backgroundColor: "#0f1a36", borderWidth: 1, borderColor: "#1f2a4a", justifyContent: "center", overflow: "hidden" },
  fiber: { position: "absolute", borderRadius: 999, alignItems: "center", justifyContent: "center" },
  highlight: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, borderRadius: 999, backgroundColor: "white" },
  zline: { position: "absolute", width: 2, top: 2, bottom: 2, borderRadius: 2, backgroundColor: "#334155" },
});

// --- Dev tests (console only) ---
const __DEV__SAFE__: boolean = typeof __DEV__ !== "undefined" ? __DEV__ : false;
if (__DEV__SAFE__) {
  const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;
  const tests = [
    { name: "sigmoid(0)=0.5", run: () => sigmoid(0), expect: 0.5 },
    { name: "dynamic half-length mapping", run: () => {
        // Track 300, L=6, rmin=6 → relaxed inner=288; half=144; maxRight=300-6-144=150
        const r = computeRightInsetDynamic(1, 1, 300, 6, 6, 0.5); return Number(near(r, 150));
      }, expect: 1 },
  ];
  const results = tests.map(t => ({ name: t.name, pass: (typeof t.expect === 'number' && t.expect === 1) ? t.run() === 1 : near(t.run() as any, t.expect as any), got: t.run(), expected: t.expect }));
  const failed = results.filter(r => !r.pass); if (failed.length) console.error("[Worm Tests] FAIL", failed); else console.log("[Worm Tests] PASS", results);
}
