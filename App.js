import React, { useMemo, useRef, useEffect, useState, useCallback } from "react";
import { View, Text, StyleSheet, Animated, Easing, PanResponder, SafeAreaView } from "react-native";

/**
 * Muscle Fiber Interaction App
 * - A single muscle fiber contracts from 0→1 based on user touch amount.
 * - Quick stroke: instant contraction response.
 * - Long press: charges toward max while held, then releases/relaxes when released.
 *
 * Run with Expo:
 *   1) npx create-expo-app muscle-fiber
 *   2) replace App.js with this file
 *   3) npx expo start
 */

// NOTE: Some online preview bundlers (e.g., jsDelivr + Rollup) fail on named exports inside App.js.
// To keep compatibility, helpers are defined as plain consts (no `export`).

// --- Pure helpers (testable) ---
const clampIntensity = (i) => Math.max(0.25, Math.min(1, i));
const computeDecayDuration = (base) => Math.max(200, 600 * Math.max(0, Math.min(1, base || 0)));

// Provide a safe __DEV__ guard for non-Metro environments
const __DEV__SAFE__ = typeof __DEV__ !== "undefined" ? __DEV__ : false;

export default function App() {
  // Animated contraction value in [0,1]
  const contraction = useRef(new Animated.Value(0)).current;
  const chargingAnim = useRef(null);
  const decayAnim = useRef(null);
  const quickStrokeHoldTimeout = useRef(null);

  // Keep a **state** value in sync for UI text and any logic that must re-render.
  const [contractionValue, setContractionValue] = useState(0);
  useEffect(() => {
    const id = contraction.addListener(({ value }) => {
      // setState ensures render stays in sync with animated driver
      setContractionValue(value);
    });
    return () => contraction.removeListener(id);
  }, [contraction]);

  // Helper: stop any running animations/timeouts
  const stopAll = useCallback(() => {
    if (chargingAnim.current && typeof chargingAnim.current.stop === "function") {
      chargingAnim.current.stop();
    }
    if (decayAnim.current && typeof decayAnim.current.stop === "function") {
      decayAnim.current.stop();
    }
    if (quickStrokeHoldTimeout.current) {
      clearTimeout(quickStrokeHoldTimeout.current);
      quickStrokeHoldTimeout.current = null;
    }
  }, []);

  const startCharge = useCallback(() => {
    stopAll();
    chargingAnim.current = Animated.timing(contraction, {
      toValue: 1,
      duration: 700, // time to reach max on sustained press
      easing: Easing.out(Easing.quad),
      useNativeDriver: false,
    });
    chargingAnim.current.start();
  }, [contraction, stopAll]);

  const startDecay = useCallback(
    (fromValue = null) => {
      // Relax back to 0. Duration scales with how contracted it is
      stopAll();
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
    (intensity = 1) => {
      // Instant pop to a high contraction, brief hold, then decay
      stopAll();
      const clamped = clampIntensity(intensity);
      Animated.timing(contraction, {
        toValue: clamped,
        duration: 90,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: false,
      }).start(() => {
        quickStrokeHoldTimeout.current = setTimeout(() => startDecay(clamped), 140);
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
          // Finger down → start charging
          startCharge();
        },
        onPanResponderMove: (_, gesture) => {
          // Quick stroke detection: high resultant velocity
          const v = Math.hypot(gesture.vx, gesture.vy); // RN supplies vx/vy (gesture velocity)
          if (v > 1.2) {
            // Map velocity to intensity a bit
            const intensity = Math.min(1, 0.5 + (v - 1.2) * 0.4);
            quickStroke(intensity);
          }
        },
        onPanResponderRelease: () => {
          // Let go → relax
          startDecay();
        },
        onPanResponderTerminate: () => {
          startDecay();
        },
      }),
    [quickStroke, startCharge, startDecay]
  );

  // Visuals
  // Fiber length shrinks with contraction (e.g., 100% → 65%)
  const fiberWidth = contraction.interpolate({
    inputRange: [0, 1],
    outputRange: ["100%", "65%"],
  });

  // Thickness slightly increases, simulating bulging
  const fiberHeight = contraction.interpolate({
    inputRange: [0, 1],
    outputRange: [22, 32],
  });

  // Color warms with effort
  const fiberColor = contraction.interpolate({
    inputRange: [0, 1],
    outputRange: ["rgb(220,220,230)", "rgb(255,105,97)"],
  });

  // End-cap inset to simulate Z-lines approaching each other
  const zInset = contraction.interpolate({
    inputRange: [0, 1],
    outputRange: [8, 26],
  });

  // Subtle pulse of a highlight band with effort
  const highlightOpacity = contraction.interpolate({
    inputRange: [0, 1],
    outputRange: [0.15, 0.5],
  });

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.container} {...panResponder.panHandlers}>
        <Text style={styles.title}>Muscle Fiber</Text>

        <View style={styles.playArea}>
          {/* Track / bed */}
          <View style={styles.track}>
            {/* Z-lines */}
            <Animated.View style={[styles.zline, { left: zInset }]} />
            <Animated.View style={[styles.zline, { right: zInset }]} />

            {/* Fiber */}
            <Animated.View
              style={[
                styles.fiber,
                {
                  width: fiberWidth,
                  height: fiberHeight,
                  backgroundColor: fiberColor,
                },
              ]}
            >
              <Animated.View style={[styles.highlight, { opacity: highlightOpacity }]} />
            </Animated.View>
          </View>
        </View>

        <View style={styles.readoutRow}>
          <Text style={styles.readoutLabel}>Contraction</Text>
          <Animated.Text
            style={[
              styles.readoutValue,
              {
                color: contraction.interpolate({
                  inputRange: [0, 1],
                  outputRange: ["#6b7280", "#ef4444"],
                }),
              },
            ]}
          >
            {contractionValue.toFixed(2)}
          </Animated.Text>
        </View>

        <Text style={styles.tip}>Hold to charge. Flick for instant twitch.</Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#0b1020" },
  container: {
    flex: 1,
    paddingHorizontal: 20,
    paddingTop: 24,
    alignItems: "center",
    gap: 18,
  },
  title: {
    fontSize: 22,
    color: "#e5e7eb",
    fontWeight: "600",
    letterSpacing: 0.5,
  },
  playArea: { flex: 1, width: "100%", justifyContent: "center", alignItems: "center" },
  track: {
    width: "100%",
    height: 160,
    borderRadius: 20,
    backgroundColor: "#0f1a36",
    borderWidth: 1,
    borderColor: "#1f2a4a",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  fiber: {
    borderRadius: 999,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    alignItems: "center",
    justifyContent: "center",
  },
  highlight: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    borderRadius: 999,
    backgroundColor: "white",
  },
  zline: {
    position: "absolute",
    width: 2,
    top: 36,
    bottom: 36,
    borderRadius: 2,
    backgroundColor: "#334155",
  },
  readoutRow: { flexDirection: "row", gap: 8, alignItems: "baseline" },
  readoutLabel: { color: "#94a3b8", fontSize: 14, letterSpacing: 0.3 },
  readoutValue: { fontVariant: ["tabular-nums"], fontSize: 18, fontWeight: "700" },
  tip: { color: "#64748b", fontSize: 13 },
});

// --- Lightweight runtime tests (run only in dev or when __DEV__ is undefined but we explicitly enable) ---
if (__DEV__SAFE__) {
  const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
  const tests = [
    // Existing tests (unchanged)
    {
      name: "clampIntensity below min",
      run: () => clampIntensity(0.01),
      expect: 0.25,
    },
    {
      name: "clampIntensity within range",
      run: () => clampIntensity(0.7),
      expect: 0.7,
    },
    {
      name: "clampIntensity above max",
      run: () => clampIntensity(5),
      expect: 1,
    },
    {
      name: "computeDecayDuration lower bound",
      run: () => computeDecayDuration(0),
      expect: 200,
    },
    {
      name: "computeDecayDuration scales",
      run: () => computeDecayDuration(1),
      expect: 600,
    },
    {
      name: "computeDecayDuration clamps input",
      run: () => computeDecayDuration(10),
      expect: 600,
    },
    // Additional tests
    {
      name: "clampIntensity exact lower boundary",
      run: () => clampIntensity(0.25),
      expect: 0.25,
    },
    {
      name: "clampIntensity exact upper boundary",
      run: () => clampIntensity(1),
      expect: 1,
    },
    {
      name: "computeDecayDuration negative clamps to lower bound",
      run: () => computeDecayDuration(-5),
      expect: 200,
    },
    {
      name: "computeDecayDuration mid value",
      run: () => computeDecayDuration(0.5),
      expect: 300,
    },
  ];

  const results = tests.map((t) => ({
    name: t.name,
    pass: near(t.run(), t.expect),
    got: t.run(),
    expected: t.expect,
  }));

  const failed = results.filter((r) => !r.pass);
  if (failed.length) {
    console.error("[MuscleFiber Tests] FAIL", failed);
  } else {
    console.log("[MuscleFiber Tests] PASS", results);
  }
}
