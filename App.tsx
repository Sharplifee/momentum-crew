import React, { useCallback, useRef, useState } from "react";
import { StyleSheet } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { WebView } from "react-native-webview";
import * as Notifications from "expo-notifications";

import { Opening } from "./src/Opening";
import { setToken, startTracking, stopTracking, getDeviceToken, setDeviceToken } from "./src/tracking";

const CRM = "https://crm.momentumlandscapingut.com";

/**
 * Momentum Crew.
 *
 * There is deliberately NO native sign-in screen. The old build had one, which
 * meant signing in twice to the same system — once natively, then again on the
 * web inside the very same app — and two places for a login bug to hide.
 *
 * The web sign-in is now the only one. This shell watches for the Supabase
 * session the CRM stores after that sign-in, hands the token to the background
 * location task, and otherwise stays out of the way.
 */

// Report "painted" only once the page's own dark background is really on
// screen: stylesheet applied (html is not white) and two frames drawn. Firing
// at DOMContentLoaded let the launch screen fade onto a page whose CSS had not
// arrived yet, which showed as one white frame.
const PAINTED = `
(function () {
  var sent = false;
  function send() { if (sent) return; sent = true; window.ReactNativeWebView && window.ReactNativeWebView.postMessage('{"type":"painted"}'); }
  function dark() {
    try {
      var c = getComputedStyle(document.documentElement).backgroundColor || '';
      var m = c.match(/\\d+/g);
      return m && m.length >= 3 && (+m[0] + +m[1] + +m[2]) < 120;
    } catch (e) { return false; }
  }
  function check() {
    if (sent) return;
    if (document.body && dark()) {
      requestAnimationFrame(function () { requestAnimationFrame(send); });
    } else {
      setTimeout(check, 50);
    }
  }
  if (document.readyState !== 'loading') check(); else document.addEventListener('DOMContentLoaded', check);
})();
true;
`;

// Read the session the CRM already holds and pass it out. Runs on every page
// load and again every few seconds, because a sign-in can happen at any point.
const BRIDGE = `
(function () {
  function parseSession(raw) {
    if (!raw) return null;
    try {
      if (raw.slice(0, 7) === 'base64-') {
        var b = raw.slice(7).replace(/-/g, '+').replace(/_/g, '/');
        while (b.length % 4) b += '=';
        raw = atob(b);
      }
      var v = JSON.parse(raw);
      var t = v && (v.access_token || (v[0] && v[0].access_token) || (Array.isArray(v) && v[0]));
      if (typeof t === 'string' && t.length > 20) return t;
    } catch (e) {}
    return null;
  }
  function findSession() {
    // The CRM signs in with @supabase/ssr, which keeps the session in a
    // cookie named sb-<ref>-auth-token (chunked as .0, .1, ... when long),
    // not in localStorage. Check the cookie first, localStorage as a fallback.
    try {
      var jar = {};
      document.cookie.split(';').forEach(function (c) {
        var i = c.indexOf('=');
        if (i < 0) return;
        var k = c.slice(0, i).trim(), val = c.slice(i + 1).trim();
        if (k.indexOf('-auth-token') !== -1) jar[k] = decodeURIComponent(val);
      });
      var bases = {};
      Object.keys(jar).forEach(function (k) {
        var m = k.match(/^(.*-auth-token)(?:\\.(\\d+))?$/);
        if (!m) return;
        bases[m[1]] = bases[m[1]] || [];
        bases[m[1]][m[2] ? Number(m[2]) : 0] = jar[k];
      });
      for (var base in bases) {
        var t = parseSession(bases[base].join(''));
        if (t) return t;
      }
    } catch (e) {}
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!k || k.indexOf('-auth-token') === -1) continue;
        var t2 = parseSession(localStorage.getItem(k));
        if (t2) return t2;
      }
    } catch (e) {}
    return null;
  }
  // Tell the shell only when the session actually changes (sign-in,
  // sign-out, refresh) — not a message every five seconds forever.
  var last;
  function post() {
    var t = findSession();
    if (t === last) return;
    last = t;
    window.ReactNativeWebView && window.ReactNativeWebView.postMessage(
      JSON.stringify({ type: 'session', token: t })
    );
  }
  post();
  setInterval(post, 5000);
  true;
})();
`;

export default function App() {
  const web = useRef<WebView>(null);
  // The opening covers the CRM until the CRM has painted. `run` restarts it
  // from the top if iOS throws the page away and it has to load again.
  const [run, setRun] = useState(1);
  const [painted, setPainted] = useState(false);
  const [opened, setOpened] = useState(false);
  const tracking = useRef(false);
  const starting = useRef(false);   // one start at a time — no duplicate prompts or registrations

  const onMessage = useCallback(async (e: any) => {
    let msg: any;
    try { msg = JSON.parse(e.nativeEvent.data); } catch { return; }
    if (msg?.type === "painted") { setPainted(true); return; }
    if (msg?.type !== "session") return;

    setToken(msg.token ?? null);

    if (msg.token) {
      // Swap the hour-long web session for a long-lived device token, saved on
      // the phone, so background location keeps working after iOS relaunches
      // the app. Refreshed at most once a week.
      const saved = getDeviceToken();
      if (!saved || Date.now() - saved.at > 7 * 86400_000) {
        const r = await fetch(`${CRM}/api/crm/device-token`, {
          method: "POST", headers: { Authorization: `Bearer ${msg.token}` },
        }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
        if (r?.token) setDeviceToken(r.token);
      }
    }

    if (msg.token && !tracking.current && !starting.current) {
      starting.current = true;
      try {
        // iOS asks for location once, ever; after that these calls return
        // the saved answer without showing anything.
        tracking.current = await startTracking();
        const { status } = await Notifications.requestPermissionsAsync();
        if (status === "granted") {
          const t = await Notifications.getDevicePushTokenAsync();
          const auth = getDeviceToken()?.token ?? msg.token;
          await fetch(`${CRM}/api/crm/push-token`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${auth}` },
            body: JSON.stringify({ token: t.data, platform: "ios" }),
          }).catch(() => null);
        }
      } catch {} finally { starting.current = false; }
    }

    // Signed out on the web: stop reporting location and forget this device.
    if (!msg.token) {
      setDeviceToken(null);
      if (tracking.current) { await stopTracking(); tracking.current = false; }
    }
  }, []);

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      {/* No safe-area insets here: the WebView runs edge-to-edge and the CRM
          pads its own header and tab bar with env(safe-area-inset-*), so the
          page's own black reaches the notch and the home indicator. */}
      <SafeAreaView style={styles.safe} edges={[]}>
        <WebView
          ref={web}
          source={{ uri: CRM }}
          injectedJavaScript={BRIDGE}
          // Tell the shell the moment the page's HTML is on screen
          // (DOMContentLoaded) instead of waiting for every image and font.
          injectedJavaScriptBeforeContentLoaded={PAINTED}
          onMessage={onMessage}
          // No onLoadEnd reveal: it can fire before the page has painted.
          // The painted message (or the opening's own 10 s limit) starts the reveal.
          // The CRM keeps the session in localStorage; without these the shell
          // would forget it every launch and ask the crew to sign in daily.
          sharedCookiesEnabled
          thirdPartyCookiesEnabled
          domStorageEnabled
          javaScriptEnabled
          allowsBackForwardNavigationGestures
          // No automatic phone/date/address links: they change the page text
          // before the CRM loads and force a full redraw (React #425/#422).
          dataDetectorTypes="none"
          pullToRefreshEnabled
          originWhitelist={["https://*.momentumlandscapingut.com"]}
          contentInsetAdjustmentBehavior="never"
          automaticallyAdjustContentInsets={false}
          style={styles.web}
          // Transparent WebView → react-native-webview sets WKWebView.opaque = NO,
          // so before the first paint you see the #0a0a0a container, never white.
          containerStyle={styles.webContainer}
          // iOS shuts the page's process down when the phone is short on memory,
          // usually while the app is in the background. The page does not come
          // back by itself: without reload() the logo stayed up forever.
          onContentProcessDidTerminate={() => {
            setPainted(false); setOpened(false); setRun((n) => n + 1);
            web.current?.reload();
          }}
        />
        {!opened && <Opening key={run} ready={painted} onDone={() => setOpened(true)} />}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#0a0a0a" },
  web: { flex: 1, backgroundColor: "transparent" },
  webContainer: { flex: 1, backgroundColor: "#0a0a0a" },
});
