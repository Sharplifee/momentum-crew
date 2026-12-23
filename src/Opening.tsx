import React, { useEffect, useRef } from "react";
import { Animated, Image, StyleSheet } from "react-native";
import { useVideoPlayer, VideoView } from "expo-video";

/**
 * The opening: tap the icon → Momentum logo → logo blows away as dust → CRM.
 *
 * splash.png is the clip's own still logo and is also iOS's launch image, same
 * size and place, so the hand-off from iOS to the app does not show. It holds
 * for as long as the CRM needs to load. Then opening.mp4 (the clip from the
 * moment the logo starts to move) plays once, and the CRM comes up through the
 * last of the dust. The app therefore never sits on an empty screen after the
 * logo has gone.
 *
 * Both files are 1080x2400 so "cover" fills every iPhone with no visible edge.
 */
const HOLD_MS = 800;        // the clip's own still hold, kept as the minimum
const LIMIT_MS = 10000;     // never keep anyone waiting on the logo longer
const REVEAL_AT_MS = 750;   // dust is thinning out
const REVEAL_MS = 450;

export function Opening({ ready, onDone }: { ready: boolean; onDone: () => void }) {
  const still = useRef(new Animated.Value(1)).current;
  const cover = useRef(new Animated.Value(1)).current;
  const shownAt = useRef(Date.now()).current;
  const started = useRef(false);
  const done = useRef(onDone);
  done.current = onDone;

  const player = useVideoPlayer(require("../assets/opening.mp4"), (p) => {
    p.loop = false;
    p.muted = true;
    p.audioMixingMode = "mixWithOthers"; // never pause the crew's music
  });

  const play = useRef(() => {
    if (started.current) return;
    started.current = true;
    let canPlay = false;
    try { canPlay = player.status === "readyToPlay"; if (canPlay) player.play(); } catch { canPlay = false; }
    // If the clip can't play, the logo simply fades: the CRM still opens.
    if (canPlay) Animated.timing(still, { toValue: 0, duration: 60, useNativeDriver: true }).start();
    Animated.timing(cover, {
      toValue: 0, delay: canPlay ? REVEAL_AT_MS : 0, duration: canPlay ? REVEAL_MS : 260, useNativeDriver: true,
    }).start(() => done.current());
  }).current;

  useEffect(() => { const t = setTimeout(play, LIMIT_MS); return () => clearTimeout(t); }, [play]);
  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(play, Math.max(0, HOLD_MS - (Date.now() - shownAt)));
    return () => clearTimeout(t);
  }, [ready, play, shownAt]);

  return (
    <Animated.View style={[styles.fill, { opacity: cover }]} pointerEvents="none">
      <VideoView player={player} style={styles.fill} contentFit="cover" nativeControls={false} allowsFullscreen={false} />
      <Animated.View style={[styles.fill, { opacity: still }]}>
        <Image source={require("../assets/splash.png")} style={styles.image} resizeMode="cover" />
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: { ...StyleSheet.absoluteFillObject, backgroundColor: "#080a0b" },
  image: { width: "100%", height: "100%" },
});
