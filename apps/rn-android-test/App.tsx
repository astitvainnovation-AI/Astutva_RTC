import React, { useEffect, useRef, useState } from 'react';
import {
  Button,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { registerGlobals } from 'react-native-webrtc';
import {
  createClient,
  initialize,
  type RtcStatsSnapshot,
  type YaroRtcClient,
} from 'react-native-yaro-rtc';

registerGlobals();

export default function App() {
  const [signalingUrl, setSignalingUrl] = useState('ws://10.0.2.2:3202');
  const [appId, setAppId] = useState('');
  const [channelName, setChannelName] = useState('yaro-android-room');
  const [uid, setUid] = useState('device-a');
  const [token, setToken] = useState('');
  const [status, setStatus] = useState('idle');
  const [stats, setStats] = useState<RtcStatsSnapshot | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const clientRef = useRef<YaroRtcClient | null>(null);

  const appendLog = (line: string) => {
    console.log('[YARO_RTC_EVENT]', line);
    setLogs((prev) => [`[${new Date().toLocaleTimeString()}] ${line}`, ...prev.slice(0, 29)]);
  };

  useEffect(() => {
    const timer = setInterval(() => {
      if (clientRef.current) {
        void clientRef.current
          .getStats()
          .then((s) => {
            setStats(s);
            console.log('[YARO_RTC_STATS]', JSON.stringify(s));
          })
          .catch(() => undefined);
      }
    }, 1000);
    return () => {
      clearInterval(timer);
      void clientRef.current?.destroy();
    };
  }, []);

  const loadPreset = async (targetUid: 'device-a' | 'device-b') => {
    try {
      const res = await fetch(`http://127.0.0.1:3209/config?uid=${targetUid}`);
      const cfg = (await res.json()) as {
        signalingUrl: string;
        appId: string;
        channelName: string;
        uid: string;
        token: string;
      };
      setSignalingUrl(cfg.signalingUrl);
      setAppId(cfg.appId);
      setChannelName(cfg.channelName);
      setUid(cfg.uid);
      setToken(cfg.token);
      appendLog(`Loaded config for ${cfg.uid}`);
    } catch (err) {
      setUid(targetUid);
      setSignalingUrl('ws://127.0.0.1:3202');
      appendLog(`Config fetch failed (${String(err)}); set uid=${targetUid}`);
    }
  };

  const handleJoin = async () => {
    try {
      initialize({ appId, signalingUrl });
      const c = createClient();
      clientRef.current = c;

      c.on('connectionStateChanged', ({ state, reason }) => {
        setStatus(reason ? `${state} (${reason})` : state);
        appendLog(`State: ${state}${reason ? ` - ${reason}` : ''}`);
      });
      c.on('participantJoined', (p) => appendLog(`Joined: ${p.uid} (${p.role})`));
      c.on('participantLeft', (p) => appendLog(`Left: ${p.uid}`));
      c.on('producerAdded', (p) => appendLog(`Remote producer: ${p.uid} (${p.kind})`));
      c.on('muteChanged', (m) => appendLog(`Mute sync: ${m.uid} paused=${String(m.paused)}`));
      c.on('audioRouteChanged', (r) => appendLog(`Audio route: ${r.route}`));
      c.on('error', (e) => appendLog(`Error [${e.code}]: ${e.message}`));

      await c.joinRoom({ channelName, uid, token, role: 'publisher' });
      appendLog(`Connected to ${channelName} as ${uid}`);
    } catch (err) {
      appendLog(`Join failed: ${String(err)}`);
    }
  };

  const handleLeave = async () => {
    await clientRef.current?.leaveRoom();
    setStats(null);
    appendLog('Left room cleanly');
  };

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.inner}>
        <Text style={styles.title}>YaroRTC — Two-Device Android Test Mode</Text>
        <Text style={styles.status}>Connection State: {status}</Text>

        <View style={styles.row}>
          <Button title="Load Device A" onPress={() => void loadPreset('device-a')} />
          <Button title="Load Device B" onPress={() => void loadPreset('device-b')} />
        </View>

        <TextInput style={styles.input} value={signalingUrl} onChangeText={setSignalingUrl} placeholder="Signaling WS URL" />
        <TextInput style={styles.input} value={appId} onChangeText={setAppId} placeholder="App ID" />
        <TextInput style={styles.input} value={channelName} onChangeText={setChannelName} placeholder="Channel" />
        <TextInput style={styles.input} value={uid} onChangeText={setUid} placeholder="UID (device-a / device-b)" />
        <TextInput style={styles.input} value={token} onChangeText={setToken} placeholder="RTC Token" />

        <View style={styles.row}>
          <Button title="Join" onPress={() => void handleJoin()} />
          <Button title="Mute" onPress={() => void clientRef.current?.muteAudio()} />
          <Button title="Unmute" onPress={() => void clientRef.current?.unmuteAudio()} />
          <Button title="Speaker" onPress={() => void clientRef.current?.setAudioRoute('speaker')} />
          <Button title="Earpiece" onPress={() => void clientRef.current?.setAudioRoute('earpiece')} />
          <Button title="Bluetooth" onPress={() => void clientRef.current?.setAudioRoute('bluetooth')} />
          <Button title="Reconnect" onPress={() => void clientRef.current?.reconnect()} />
          <Button title="Leave" onPress={() => void handleLeave()} />
        </View>

        <Text style={styles.section}>Live WebRTC & RTP Stats</Text>
        <View style={styles.box}>
          <Text style={styles.mono}>
            {stats
              ? JSON.stringify(
                  {
                    connectionState: stats.connectionState,
                    sendIceState: stats.sendIceState,
                    recvIceState: stats.recvIceState,
                    sendDtlsState: stats.sendDtlsState !== 'N/A' ? stats.sendDtlsState : stats.sendTransportState,
                    recvDtlsState: stats.recvDtlsState !== 'N/A' ? stats.recvDtlsState : stats.recvTransportState,
                    outboundPacketsSent: stats.outboundPacketsSent,
                    inboundPacketsReceived: stats.inboundPacketsReceived,
                    outboundBytesSent: stats.outboundBytesSent,
                    inboundBytesReceived: stats.inboundBytesReceived,
                    packetLoss: stats.packetLoss,
                    jitterMs: stats.jitterMs ?? 'N/A',
                    rttMs: stats.rttMs ?? 'N/A',
                    audioTrackState: stats.audioTrackState,
                    muted: stats.muted,
                    audioRoute: stats.audioRoute,
                  },
                  null,
                  2,
                )
              : 'Not connected'}
          </Text>
        </View>

        <Text style={styles.section}>Event Log</Text>
        <View style={styles.box}>
          <Text style={styles.mono}>{logs.join('\n') || 'No events yet'}</Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  inner: { padding: 16, gap: 8 },
  title: { fontSize: 18, fontWeight: '700' },
  status: { fontWeight: '600', color: '#0a6' },
  section: { fontWeight: '700', marginTop: 8 },
  input: { borderWidth: 1, borderColor: '#ccc', padding: 8, borderRadius: 4 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  box: { backgroundColor: '#111', padding: 10, borderRadius: 6 },
  mono: { color: '#0f0', fontFamily: 'monospace', fontSize: 12 },
});
