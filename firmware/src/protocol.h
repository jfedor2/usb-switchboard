// Copyright (c) 2026 Jacek Fedorynski
// SPDX-License-Identifier: MIT

// The protocol between the PC and the board, over a vendor-defined HID
// interface (usage page 0xFF00, usage 0x01).
//
// The PC sends a request with SET_FEATURE (report ID 1) and reads the
// response with GET_FEATURE (report ID 1). Both are SB_REPORT_SIZE bytes
// (not counting the report ID), little-endian:
//
//   0       protocol version (SB_PROTOCOL_VERSION)
//   1       command
//   2       sequence number, chosen by the PC, echoed in the response
//   3       result (responses only, 0 in requests)
//   4..58   payload
//   59..62  CRC-32 (the same as zlib's) of bytes 0..58
//
// A request with a wrong CRC or protocol version changes nothing; its
// response has result SB_RESULT_BAD_CRC or SB_RESULT_BAD_VERSION. Until
// the first request, GET_FEATURE returns result SB_RESULT_NO_REQUEST.

#ifndef PROTOCOL_H
#define PROTOCOL_H

#define SB_REPORT_ID 1
#define SB_REPORT_SIZE 63
#define SB_PROTOCOL_VERSION 1
#define SB_PAYLOAD_OFFSET 4
#define SB_PAYLOAD_SIZE 55
#define SB_CRC_OFFSET 59

#define SB_FIRMWARE_VERSION_MAJOR 1
#define SB_FIRMWARE_VERSION_MINOR 2

#define SB_CHANNELS 12
#define SB_PORTS 16

enum {
    // payload[0]: 1 to clear the latched faults after reporting them
    SB_CMD_GET_STATUS = 1,
    // payload[0]: channel 1-12, payload[1]: port 1-16, or 0 to disconnect.
    // Break before make: the channel is disconnected, its switches set to
    // the new port, then enabled.
    SB_CMD_CONNECT = 2,
    // payload[0]: channel 1-12, or 0 for all, payload[1]: 1 on, 0 off
    SB_CMD_POWER = 3,
    // payload[0]: channel 1-12, or 0 for all, payload[1]: 1 on, 0 off
    SB_CMD_LED = 4,
    // every channel disconnected, unpowered, LED off
    SB_CMD_ALL_OFF = 5,
    // payload[0..3]: "BOOT". Reboots into the RP2040's USB bootloader
    // (after the response is read, or 200 ms).
    SB_CMD_BOOTLOADER = 6,
    // payload[0]: channel 1-12, or 0 for all, payload[1]: 1 follow, 0 not.
    // A following channel's power follows the VBUS sensed on the port its
    // data lines are switched to, the way a device plugged into a hub's port
    // gets its power from the hub: on once VBUS has been there for
    // SB_FOLLOW_ON_MS, off once it's been gone for SB_FOLLOW_OFF_MS, off while
    // it's disconnected. Turning following off leaves the power as it is;
    // SB_CMD_POWER and SB_CMD_ALL_OFF turn it off for their channels.
    SB_CMD_FOLLOW = 7,
    // 8 was SET_HUB in firmware 1.1, removed in 1.2: don't reuse it
};

#define SB_FOLLOW_ON_MS 5
#define SB_FOLLOW_OFF_MS 2

enum {
    SB_RESULT_OK = 0,
    SB_RESULT_BAD_CRC = 1,
    SB_RESULT_BAD_VERSION = 2,
    SB_RESULT_BAD_COMMAND = 3,
    SB_RESULT_BAD_ARGUMENT = 4,
    // another channel is connected to that port
    SB_RESULT_PORT_IN_USE = 5,
    // the channel's expander didn't answer
    SB_RESULT_EXPANDER_ERROR = 6,
    SB_RESULT_NO_REQUEST = 7,
};

// GET_STATUS response payload
#define SB_STATUS_FW_MAJOR 0
#define SB_STATUS_FW_MINOR 1
#define SB_STATUS_RAIL_MV 2      // u16, the 5 V rail
#define SB_STATUS_FLAGS 4        // SB_FLAG_*
#define SB_STATUS_PORT_VBUS 5    // u16, bit n-1: port n's VBUS is present
#define SB_STATUS_CHANNELS 7     // number of channels
#define SB_STATUS_CHANNEL 8      // per channel: port (0 = none), SB_CH_* flags
#define SB_STATUS_SIZE (SB_STATUS_CHANNEL + 2 * SB_CHANNELS)

#define SB_FLAG_EFUSE_FAULT 0x01          // the power input's eFuse reports a fault now
#define SB_FLAG_EFUSE_FAULT_LATCHED 0x02  // ... or did since the faults were last cleared

#define SB_CH_PRESENT 0x01        // its expander answers
#define SB_CH_POWER 0x02
#define SB_CH_LED 0x04
#define SB_CH_FAULT 0x08          // its load switch reports a fault (overcurrent) now
#define SB_CH_FAULT_LATCHED 0x10  // ... or did since the faults were last cleared
#define SB_CH_FOLLOW 0x20         // its power follows its port's VBUS (SB_CMD_FOLLOW)

#endif
