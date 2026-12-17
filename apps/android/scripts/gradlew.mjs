// The Gradle wrapper with the arguments given, the same on Windows and POSIX (npm runs a script with cmd.exe on Windows,
// which cannot run ./gradlew, and there is no gradlew.bat): the wrapper's jar on the JDK's java, without a shell, so a
// path with spaces (a JDK under Program Files) needs no quoting.
//
//   node scripts/gradlew.mjs <task> [args...]     (npm run test / build --workspace @bob/android)
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ANDROID = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The JDK's java: JAVA_HOME's, else PATH's. */
export const java = (env = process.env) => (env.JAVA_HOME ? join(env.JAVA_HOME, 'bin', 'java') : 'java');

/** The env with ANDROID_HOME defaulted to the Android Studio SDK (%LOCALAPPDATA%\Android\Sdk) when no SDK is named: a fresh
 * worktree has no local.properties, and Gradle then stops at "SDK location not found". */
export const withSdk = (env) =>
  env.ANDROID_HOME || env.ANDROID_SDK_ROOT || !env.LOCALAPPDATA ? env : { ...env, ANDROID_HOME: join(env.LOCALAPPDATA, 'Android', 'Sdk') };

/** Runs the wrapper in the Android project with `args`; its exit status, 1 when it never started or was killed. `spawn` is for tests. */
export function gradlew(args, { env = process.env, spawn = spawnSync, cwd = ANDROID } = {}) {
  const run = spawn(java(env), ['-cp', resolve(cwd, 'gradle/wrapper/gradle-wrapper.jar'), 'org.gradle.wrapper.GradleWrapperMain', ...args],
    { cwd, stdio: 'inherit', env: withSdk(env) });
  if (run.error) console.error(`gradlew: java did not start (${run.error.code ?? run.error.message}): set JAVA_HOME to a JDK 17+`);
  return run.status ?? 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = gradlew(process.argv.slice(2));
}
