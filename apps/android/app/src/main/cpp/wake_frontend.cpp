// JNI bridge to the micro_speech frontend with the settings microWakeWord was trained with:
// a copy of apps/cardputer/src/wake_word.cpp beginFrontend() and pushFeatures()'s quantisation.
#include <jni.h>
#include <cstdint>
#include <cstdlib>

#include "tensorflow/lite/experimental/microfrontend/lib/frontend.h"
#include "tensorflow/lite/experimental/microfrontend/lib/frontend_util.h"

namespace {
constexpr int kFeatures = 40;

FrontendState* create() {
  auto* state = static_cast<FrontendState*>(calloc(1, sizeof(FrontendState)));
  FrontendConfig config;
  FrontendFillConfigWithDefaults(&config);
  config.window.size_ms = 30;
  config.window.step_size_ms = 10;
  config.filterbank.num_channels = kFeatures;
  config.filterbank.lower_band_limit = 125.0f;
  config.filterbank.upper_band_limit = 7500.0f;
  config.noise_reduction.smoothing_bits = 10;
  config.noise_reduction.even_smoothing = 0.025f;
  config.noise_reduction.odd_smoothing = 0.06f;
  config.noise_reduction.min_signal_remaining = 0.05f;
  config.pcan_gain_control.enable_pcan = 1;
  config.pcan_gain_control.strength = 0.95f;
  config.pcan_gain_control.offset = 80.0f;
  config.pcan_gain_control.gain_bits = 21;
  config.log_scale.enable_log = 1;
  config.log_scale.scale_shift = 6;
  if (!FrontendPopulateState(&config, state, 16000)) {
    free(state);
    return nullptr;
  }
  return state;
}
}  // namespace

extern "C" JNIEXPORT jlong JNICALL
Java_fun_openbob_box_audio_WakeFrontend_nativeCreate(JNIEnv*, jclass) {
  return reinterpret_cast<jlong>(create());
}

extern "C" JNIEXPORT void JNICALL
Java_fun_openbob_box_audio_WakeFrontend_nativeDestroy(JNIEnv*, jclass, jlong handle) {
  auto* state = reinterpret_cast<FrontendState*>(handle);
  if (state == nullptr) return;
  FrontendFreeStateContents(state);
  free(state);
}

// Feeds PCM16 samples; writes every completed 10 ms slice as 40 int8 features into `out` and
// returns how many slices it wrote (at most out.length / 40).
extern "C" JNIEXPORT jint JNICALL
Java_fun_openbob_box_audio_WakeFrontend_nativeProcess(JNIEnv* env, jclass, jlong handle, jshortArray pcm, jint count, jbyteArray out) {
  auto* state = reinterpret_cast<FrontendState*>(handle);
  if (state == nullptr) return 0;
  jshort* samples = env->GetShortArrayElements(pcm, nullptr);
  jbyte* features = env->GetByteArrayElements(out, nullptr);
  const int maxSlices = env->GetArrayLength(out) / kFeatures;
  const int16_t* p = reinterpret_cast<const int16_t*>(samples);
  size_t left = static_cast<size_t>(count);
  int slices = 0;
  while (left > 0 && slices < maxSlices) {
    size_t read = 0;
    FrontendOutput o = FrontendProcessSamples(state, p, left, &read);
    if (read == 0) break;
    p += read;
    left -= read;
    if (o.size == 0) continue;
    jbyte* dst = features + slices * kFeatures;
    for (size_t i = 0; i < kFeatures && i < o.size; ++i) {
      int32_t v = ((static_cast<int32_t>(o.values[i]) * 256) + 333) / 666 - 128;
      dst[i] = static_cast<jbyte>(v < -128 ? -128 : (v > 127 ? 127 : v));
    }
    slices += 1;
  }
  env->ReleaseShortArrayElements(pcm, samples, JNI_ABORT);
  env->ReleaseByteArrayElements(out, features, 0);
  return slices;
}
