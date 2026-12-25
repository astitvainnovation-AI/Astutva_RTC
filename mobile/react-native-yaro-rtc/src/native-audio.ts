import { RTCAppError, RTCErrorCode } from '@yarortc/shared-types';
import type { AudioRoute, NativeAudioBridge } from './types.js';

interface ReactNativeModuleShape {
  ensureMicrophonePermission(): Promise<boolean>;
  startAudioSession(route: string): Promise<void>;
  stopAudioSession(): Promise<void>;
  setAudioRoute(route: string): Promise<string>;
  getAvailableAudioRoutes(): Promise<string[]>;
}

/**
 * Resolves the Android/iOS native YaroRtcAudioManager module when running inside React Native.
 */
export function createReactNativeAudioBridge(): NativeAudioBridge {
  const g = globalThis as Record<string, unknown>;
  const rn = g['__turboModuleProxy'] || g['nativeModuleProxy'] ? true : false;
  void rn;

  let nativeMod: ReactNativeModuleShape | undefined;
  let eventEmitter: {
    addListener: (ev: string, cb: (data: Record<string, unknown>) => void) => { remove: () => void };
  } | undefined;

  try {
    // Dynamic require so non-RN environments (Vitest/Node) don't fail at import time
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rnPkg = require('react-native') as {
      NativeModules?: Record<string, unknown>;
      DeviceEventEmitter?: {
        addListener: (
          ev: string,
          cb: (data: Record<string, unknown>) => void,
        ) => { remove: () => void };
      };
    };
    nativeMod = rnPkg.NativeModules?.['YaroRtcAudioManager'] as
      | ReactNativeModuleShape
      | undefined;
    eventEmitter = rnPkg.DeviceEventEmitter;
  } catch {
    nativeMod = undefined;
  }

  return {
    async ensureMicrophonePermission(): Promise<boolean> {
      if (!nativeMod) {
        throw new RTCAppError(
          RTCErrorCode.INTERNAL_ERROR,
          'YaroRtcAudioManager native module is not linked',
          500,
        );
      }
      return nativeMod.ensureMicrophonePermission();
    },
    async startAudioSession(defaultRoute: AudioRoute): Promise<void> {
      await nativeMod?.startAudioSession(defaultRoute);
    },
    async stopAudioSession(): Promise<void> {
      await nativeMod?.stopAudioSession();
    },
    async setAudioRoute(route: AudioRoute): Promise<AudioRoute> {
      if (!nativeMod) return route;
      const actual = await nativeMod.setAudioRoute(route);
      return actual as AudioRoute;
    },
    async getAvailableAudioRoutes(): Promise<AudioRoute[]> {
      if (!nativeMod) return ['earpiece', 'speaker'];
      return (await nativeMod.getAvailableAudioRoutes()) as AudioRoute[];
    },
    addListener(event: string, cb: (payload: Record<string, unknown>) => void): () => void {
      if (!eventEmitter) return () => undefined;
      const sub = eventEmitter.addListener(event, cb);
      return () => sub.remove();
    },
  };
}
