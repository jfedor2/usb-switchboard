// Copyright (c) 2026 Jacek Fedorynski
// SPDX-License-Identifier: MIT

#include <string.h>

#include "pico/unique_id.h"
#include "tusb.h"

#include "protocol.h"

#define USB_VID 0xCAFE
#define USB_PID 0xBAE2

static const tusb_desc_device_t desc_device = {
    .bLength = sizeof(tusb_desc_device_t),
    .bDescriptorType = TUSB_DESC_DEVICE,
    .bcdUSB = 0x0200,
    .bDeviceClass = 0x00,
    .bDeviceSubClass = 0x00,
    .bDeviceProtocol = 0x00,
    .bMaxPacketSize0 = CFG_TUD_ENDPOINT0_SIZE,
    .idVendor = USB_VID,
    .idProduct = USB_PID,
    .bcdDevice = (SB_FIRMWARE_VERSION_MAJOR << 8) | SB_FIRMWARE_VERSION_MINOR,
    .iManufacturer = 1,
    .iProduct = 2,
    .iSerialNumber = 3,
    .bNumConfigurations = 1,
};

// One vendor-defined feature report; HID wants an input report too, it's
// never sent.
static const uint8_t desc_report[] = {
    0x06, 0x00, 0xFF,              // Usage Page (Vendor Defined 0xFF00)
    0x09, 0x01,                    // Usage (0x01)
    0xA1, 0x01,                    // Collection (Application)
    0x85, SB_REPORT_ID,            //   Report ID (SB_REPORT_ID)
    0x15, 0x00,                    //   Logical Minimum (0)
    0x26, 0xFF, 0x00,              //   Logical Maximum (255)
    0x75, 0x08,                    //   Report Size (8)
    0x95, SB_REPORT_SIZE,          //   Report Count (SB_REPORT_SIZE)
    0x09, 0x02,                    //   Usage (0x02)
    0xB1, 0x02,                    //   Feature (Data,Var,Abs)
    0x09, 0x03,                    //   Usage (0x03)
    0x81, 0x02,                    //   Input (Data,Var,Abs)
    0xC0,                          // End Collection
};

#define CONFIG_TOTAL_LEN (TUD_CONFIG_DESC_LEN + TUD_HID_DESC_LEN)
#define EPNUM_HID 0x81

static const uint8_t desc_configuration[] = {
    TUD_CONFIG_DESCRIPTOR(1, 1, 0, CONFIG_TOTAL_LEN, 0, 100),
    TUD_HID_DESCRIPTOR(0, 0, HID_ITF_PROTOCOL_NONE, sizeof(desc_report), EPNUM_HID, 64, 10),
};

const uint8_t* tud_descriptor_device_cb(void) {
    return (const uint8_t*) &desc_device;
}

const uint8_t* tud_hid_descriptor_report_cb(uint8_t instance) {
    (void) instance;
    return desc_report;
}

const uint8_t* tud_descriptor_configuration_cb(uint8_t index) {
    (void) index;
    return desc_configuration;
}

static uint16_t desc_str[33];

const uint16_t* tud_descriptor_string_cb(uint8_t index, uint16_t langid) {
    (void) langid;
    char serial[2 * PICO_UNIQUE_BOARD_ID_SIZE_BYTES + 1];
    const char* str;
    switch (index) {
        case 0:
            desc_str[1] = 0x0409;
            desc_str[0] = (TUSB_DESC_STRING << 8) | 4;
            return desc_str;
        case 1:
            str = "jfedor";
            break;
        case 2:
            str = "USB Switchboard";
            break;
        case 3:
            pico_get_unique_board_id_string(serial, sizeof(serial));
            str = serial;
            break;
        default:
            return NULL;
    }
    size_t len = strlen(str);
    if (len > 32) {
        len = 32;
    }
    for (size_t i = 0; i < len; i++) {
        desc_str[1 + i] = str[i];
    }
    desc_str[0] = (TUSB_DESC_STRING << 8) | (2 * len + 2);
    return desc_str;
}
