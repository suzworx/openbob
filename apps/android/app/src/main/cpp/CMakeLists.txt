# The wake word's audio frontend: TensorFlow's microfrontend (Apache-2.0, tensorflow/LICENSE) and kissfft
# (BSD, third_party/kissfft/COPYING), the same sources and settings the Waveshare firmware runs.
cmake_minimum_required(VERSION 3.22.1)
project(bobwake C CXX)

file(GLOB FRONTEND_SOURCES
    ${CMAKE_CURRENT_SOURCE_DIR}/tensorflow/lite/experimental/microfrontend/lib/*.c
    ${CMAKE_CURRENT_SOURCE_DIR}/tensorflow/lite/experimental/microfrontend/lib/*.cpp)

add_library(bobwake SHARED wake_frontend.cpp ${FRONTEND_SOURCES})
target_include_directories(bobwake PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}
    ${CMAKE_CURRENT_SOURCE_DIR}/third_party/kissfft)
target_compile_options(bobwake PRIVATE -O2 -w)
