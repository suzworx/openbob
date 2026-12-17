import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { gradlew, java, withSdk } from './gradlew.mjs';

const android = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const JDK = 'C:\\Program Files\\Eclipse Adoptium\\jdk-17.0.20.101-hotspot';

describe('gradlew', () => {
  test("runs the wrapper's jar on JAVA_HOME's java in the Android project, with no shell, and returns its exit status", () => {
    const calls = [];
    const env = { JAVA_HOME: JDK };
    const status = gradlew(['testDebugUnitTest', '-PbobWakeModel=C:/Program Files/x/hey_bob.tflite'], {
      env,
      spawn: (command, args, options) => {
        calls.push({ command, args, options });
        return { status: 3 };
      },
    });
    expect(status).toBe(3);
    expect(calls).toEqual([{
      command: join(JDK, 'bin', 'java'),
      args: ['-cp', join(android, 'gradle', 'wrapper', 'gradle-wrapper.jar'), 'org.gradle.wrapper.GradleWrapperMain', 'testDebugUnitTest',
        '-PbobWakeModel=C:/Program Files/x/hey_bob.tflite'],
      options: { cwd: android, stdio: 'inherit', env },
    }]);
  });

  test("takes PATH's java without JAVA_HOME, and a wrapper that never started is a failure", () => {
    expect(java({})).toBe('java');
    const error = Object.assign(new Error('spawnSync java ENOENT'), { code: 'ENOENT' });
    expect(gradlew(['help'], { env: {}, spawn: () => ({ status: null, error }) })).toBe(1);
    expect(gradlew(['help'], { env: {}, spawn: () => ({ status: null, signal: 'SIGTERM' }) })).toBe(1);
  });

  test('names the Android Studio SDK when no SDK is set, and keeps one that is', () => {
    expect(withSdk({ LOCALAPPDATA: 'LAD' }).ANDROID_HOME).toBe(join('LAD', 'Android', 'Sdk'));
    expect(withSdk({ LOCALAPPDATA: 'L', ANDROID_HOME: 'A' }).ANDROID_HOME).toBe('A');
    expect(withSdk({ LOCALAPPDATA: 'L', ANDROID_SDK_ROOT: 'R' })).toEqual({ LOCALAPPDATA: 'L', ANDROID_SDK_ROOT: 'R' });
    expect(withSdk({})).toEqual({});
  });
});
