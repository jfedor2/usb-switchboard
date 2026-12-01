// Copyright (c) 2026 Jacek Fedorynski
// SPDX-License-Identifier: MIT

#include <string.h>

#include "pico/bootrom.h"
#include "pico/stdlib.h"
#include "tusb.h"

#include "hal.h"
#include "protocol.h"
#include "switchboard.h"

#define BOOTLOADER_DELAY_MS 200

static bool response_read;

int main(void) {
    hal_init();
    sb_init();  // first, so the channels are off as soon as possible
#ifdef PICO_DEFAULT_LED_PIN
    gpio_init(PICO_DEFAULT_LED_PIN);
    gpio_set_dir(PICO_DEFAULT_LED_PIN, GPIO_OUT);
#endif
    tusb_init();

    uint32_t bootloader_at = 0;
    while (true) {
        tud_task();
        sb_task();
#ifdef PICO_DEFAULT_LED_PIN
        // the Pico's LED: on while the PC has it configured, blinking otherwise
        gpio_put(PICO_DEFAULT_LED_PIN, tud_mounted() || (hal_millis() / 500) % 2);
#endif
        if (sb_bootloader_requested()) {
            if (bootloader_at == 0) {
                bootloader_at = hal_millis() + BOOTLOADER_DELAY_MS;
            }
            // after the PC has read the response, or in a moment if it doesn't
            if (response_read || (int32_t) (hal_millis() - bootloader_at) >= 0) {
                reset_usb_boot(0, 0);
            }
        }
    }
}

uint16_t tud_hid_get_report_cb(uint8_t instance, uint8_t report_id, hid_report_type_t report_type, uint8_t* buffer,
                               uint16_t reqlen) {
    (void) instance;
    if (report_id != SB_REPORT_ID || report_type != HID_REPORT_TYPE_FEATURE || reqlen < SB_REPORT_SIZE) {
        return 0;
    }
    memcpy(buffer, sb_last_response(), SB_REPORT_SIZE);
    response_read = sb_bootloader_requested();
    return SB_REPORT_SIZE;
}

void tud_hid_set_report_cb(uint8_t instance, uint8_t report_id, hid_report_type_t report_type, const uint8_t* buffer,
                           uint16_t bufsize) {
    (void) instance;
    if (report_id != SB_REPORT_ID || report_type != HID_REPORT_TYPE_FEATURE || bufsize < SB_REPORT_SIZE) {
        return;
    }
    uint8_t response[SB_REPORT_SIZE];
    sb_handle_request(buffer, response);
}
