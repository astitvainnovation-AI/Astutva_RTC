import React, { useState } from 'react';
import { Button, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { registerGlobals } from 'react-native-webrtc';
import { createClient, initialize, type YaroRtcClient } from 'react-native-yaro-rtc';

registerGlobals();

export default function App() {
  const [signalingUrl, setSignalingUrl] = useState('ws://10.0.2.2:3202');
  const [appId, setAppId] = useState('');
  const [channelName, setChannelName] = useState('yaro-android-room');
  const [uid, setUid] = useState('android-user-1');
  const [token, setToken] = useState('');
  const [status, setStatus] = useState('idle');
  const [client, setClient] = useState<YaroRtcClient | null>(null);

  const handleJoin = async () => {
    initialize({ appId, signalingUrl });
    const c = createClient();
    c.on('connectionStateChanged', ({ state }) => setStatus(state));
    await c.joinRoom({ channelName, uid, token, role: 'publisher' });
    setClient(c);
  };

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.inner}>
        <Text style={styles.title}>YaroRTC Android Integration Test</Text>
        <Text>Status: {status}</Text>
        <TextInput style={styles.input} value={signalingUrl} onChangeText={setSignalingUrl} placeholder="Signaling WS URL" />
        <TextInput style={styles.input} value={appId} onChangeText={setAppId} placeholder="App ID" />
        <TextInput style={styles.input} value={channelName} onChangeText={setChannelName} placeholder="Channel" />
        <TextInput style={styles.input} value={uid} onChangeText={setUid} placeholder="UID" />
        <TextInput style={styles.input} value={token} onChangeText={setToken} placeholder="RTC Token" />
        <View style={styles.row}>
          <Button title="Join" onPress={() => void handleJoin()} />
          <Button title="Mute" onPress={() => void client?.muteAudio()} />
          <Button title="Unmute" onPress={() => void client?.unmuteAudio()} />
          <Button title="Speaker" onPress={() => void client?.setAudioRoute('speaker')} />
          <Button title="Earpiece" onPress={() => void client?.setAudioRoute('earpiece')} />
          <Button title="Leave" onPress={() => void client?.leaveRoom()} />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  inner: { padding: 16, gap: 8 },
  title: { fontSize: 18, fontWeight: '700', marginBottom: 8 },
  input: { borderWidth: 1, borderColor: '#ccc', padding: 8, borderRadius: 4 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
});
