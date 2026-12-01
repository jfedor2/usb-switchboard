cmake_minimum_required(VERSION 3.13)

set(PICO_SDK_PATH "${CMAKE_CURRENT_LIST_DIR}/pico-sdk")
set(PICO_TINYUSB_PATH "${CMAKE_CURRENT_LIST_DIR}/tinyusb")
include(pico_sdk_import.cmake)

project(usb_switchboard C CXX ASM)
set(CMAKE_C_STANDARD 11)

pico_sdk_init()

add_executable(usb_switchboard
    src/main.c
    src/switchboard.c
    src/crc32.c
    src/hal_pico.c
    src/usb_descriptors.c
)
target_include_directories(usb_switchboard PRIVATE src)
target_compile_options(usb_switchboard PRIVATE -Wall -Wextra -Werror)
target_link_libraries(usb_switchboard
    pico_stdlib
    pico_unique_id
    hardware_i2c
    hardware_adc
    tinyusb_device
)
pico_add_extra_outputs(usb_switchboard)
