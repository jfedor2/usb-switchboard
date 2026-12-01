// Copyright (c) 2026 Jacek Fedorynski
// SPDX-License-Identifier: MIT

// The board's logic, independent of the hardware (see hal.h).
//
// Each channel has a TCA9554 expander: channels 1-6 on I2C0, 7-12 on I2C1,
// addresses 0x20-0x25. Its pins (DESIGN.md):
//
//   P0-P2  SEL0-SEL2 of both CH448F
//   P3     EN# of CH448F A (buses 0-7)
//   P4     EN# of CH448F B (buses 8-15)
//   P5     TPS2553 EN (the device's VBUS)
//   P6     TPS2553 FAULT# (input)
//   P7     the channel's LED, active low
//
// A port's bus index b says which switch (A for 0-7, B for 8-15) and which
// of its channels (b % 8, on SEL2..0) connects to it.

#include "switchboard.h"

#include <string.h>

#include "crc32.h"
#include "hal.h"
#include "protocol.h"

#define TCA9554_INPUT 0
#define TCA9554_OUTPUT 1
#define TCA9554_CONFIG 3

#define PIN_SEL 0x07
#define PIN_ENA_N 0x08
#define PIN_ENB_N 0x10
#define PIN_POWER 0x20
#define PIN_FAULT_N 0x40
#define PIN_LED_N 0x80

// Disconnected, unpowered, LED off. P6 is an input, its output bit is unused.
#define OUTPUT_OFF (PIN_ENA_N | PIN_ENB_N | PIN_FAULT_N | PIN_LED_N)
// Only P6 (FAULT#) an input
#define CONFIG_PINS PIN_FAULT_N

#define POLL_MS 100
#define RETRY_MS 1000

// The same as tools/ports.py's BUS (index 0 unused)
const uint8_t SB_PORT_BUS[17] = {0xFF, 2, 3, 0, 1, 4, 5, 6, 7, 13, 12, 15, 14, 11, 10, 9, 8};

typedef struct {
    bool present;
    uint8_t output;  // what's in its output register
    uint8_t port;    // 0: disconnected
    bool fault;
    bool fault_latched;
    bool follow;     // power follows the port's VBUS (SB_CMD_FOLLOW)
    bool vbus;       // the port's VBUS as last seen (following channels)
    uint32_t vbus_since;
} channel_t;

static channel_t channels[SB_CHANNELS];
static bool efuse_fault_latched;
static uint32_t last_poll;
static uint32_t last_retry;
static uint8_t last_response[SB_REPORT_SIZE];
static bool bootloader_requested;

static int i2c_bus(int ch) {
    return ch < 6 ? 0 : 1;
}

static uint8_t i2c_addr(int ch) {
    return 0x20 + ch % 6;
}

static bool write_reg(int ch, uint8_t reg, uint8_t value) {
    uint8_t buf[2] = { reg, value };
    return hal_i2c_write(i2c_bus(ch), i2c_addr(ch), buf, sizeof(buf));
}

static bool set_output(int ch, uint8_t value) {
    if (!write_reg(ch, TCA9554_OUTPUT, value)) {
        channels[ch].present = false;
        return false;
    }
    channels[ch].output = value;
    return true;
}

// Off first, then the pins as outputs, so nothing glitches on.
static bool setup_expander(int ch) {
    channel_t* c = &channels[ch];
    c->present = write_reg(ch, TCA9554_OUTPUT, OUTPUT_OFF) && write_reg(ch, TCA9554_CONFIG, CONFIG_PINS);
    c->output = OUTPUT_OFF;
    c->port = 0;
    c->fault = false;
    return c->present;
}

static void read_faults(void) {
    for (int ch = 0; ch < SB_CHANNELS; ch++) {
        channel_t* c = &channels[ch];
        uint8_t input;
        if (!c->present) {
            continue;
        }
        if (!hal_i2c_read_reg(i2c_bus(ch), i2c_addr(ch), TCA9554_INPUT, &input)) {
            c->present = false;
            continue;
        }
        c->fault = !(input & PIN_FAULT_N);
        c->fault_latched |= c->fault;
    }
}

void sb_init(void) {
    memset(channels, 0, sizeof(channels));
    for (int ch = 0; ch < SB_CHANNELS; ch++) {
        setup_expander(ch);
    }
    read_faults();
    efuse_fault_latched = hal_efuse_fault();
    last_poll = last_retry = hal_millis();
    memset(last_response, 0, sizeof(last_response));
    last_response[0] = SB_PROTOCOL_VERSION;
    last_response[3] = SB_RESULT_NO_REQUEST;
    uint32_t crc = crc32(last_response, SB_CRC_OFFSET);
    memcpy(last_response + SB_CRC_OFFSET, &crc, 4);
}

static bool port_vbus(uint32_t sense, int port) {
    return port != 0 && (sense & (1u << SB_PORT_BUS[port]));
}

static void start_following(int ch) {
    channel_t* c = &channels[ch];
    c->follow = true;
    c->vbus = port_vbus(hal_vbus_sense(), c->port);
    c->vbus_since = hal_millis();
}

// Switches following channels' power.
static void follow(void) {
    uint32_t now = hal_millis();
    uint32_t sense = hal_vbus_sense();
    for (int ch = 0; ch < SB_CHANNELS; ch++) {
        channel_t* c = &channels[ch];
        if (!c->follow || !c->present) {
            continue;
        }
        bool vbus = port_vbus(sense, c->port);
        if (vbus != c->vbus) {
            c->vbus = vbus;
            c->vbus_since = now;
        }
        bool powered = c->output & PIN_POWER;
        bool want;
        if (c->port == 0) {
            want = false;
        } else if (powered) {
            want = vbus || now - c->vbus_since < SB_FOLLOW_OFF_MS;
        } else {
            want = vbus && now - c->vbus_since >= SB_FOLLOW_ON_MS;
        }
        if (want != powered) {
            set_output(ch, want ? (c->output | PIN_POWER) : (c->output & ~PIN_POWER));
        }
    }
}

void sb_task(void) {
    follow();
    uint32_t now = hal_millis();
    if (hal_expander_int() || now - last_poll >= POLL_MS) {
        read_faults();
        last_poll = now;
    }
    efuse_fault_latched |= hal_efuse_fault();
    // An expander that didn't answer is set up again (everything off) when
    // it does.
    if (now - last_retry >= RETRY_MS) {
        for (int ch = 0; ch < SB_CHANNELS; ch++) {
            if (!channels[ch].present) {
                setup_expander(ch);
            }
        }
        last_retry = now;
    }
}

static uint8_t connect(int ch, int port) {
    channel_t* c = &channels[ch];
    if (port < 0 || port > SB_PORTS) {
        return SB_RESULT_BAD_ARGUMENT;
    }
    for (int other = 0; port != 0 && other < SB_CHANNELS; other++) {
        if (other != ch && channels[other].port == port) {
            return SB_RESULT_PORT_IN_USE;
        }
    }
    if (!c->present) {
        return SB_RESULT_EXPANDER_ERROR;
    }
    if (c->port == port) {
        return SB_RESULT_OK;
    }
    // break before make: both switches off, select, then the one switch on
    uint8_t out = c->output | PIN_ENA_N | PIN_ENB_N;
    if (!set_output(ch, out)) {
        return SB_RESULT_EXPANDER_ERROR;
    }
    c->port = 0;
    if (port == 0) {
        return SB_RESULT_OK;
    }
    uint8_t bus = SB_PORT_BUS[port];
    out = (out & ~PIN_SEL) | (bus % 8);
    if (!set_output(ch, out)) {
        return SB_RESULT_EXPANDER_ERROR;
    }
    out &= ~(bus < 8 ? PIN_ENA_N : PIN_ENB_N);
    if (!set_output(ch, out)) {
        return SB_RESULT_EXPANDER_ERROR;
    }
    c->port = port;
    return SB_RESULT_OK;
}

// channel 0: all of them (the ones whose expander answers)
static uint8_t set_pin(int channel, uint8_t pin, bool high) {
    if (channel < 0 || channel > SB_CHANNELS) {
        return SB_RESULT_BAD_ARGUMENT;
    }
    uint8_t result = SB_RESULT_OK;
    for (int ch = 0; ch < SB_CHANNELS; ch++) {
        if (channel != 0 && ch != channel - 1) {
            continue;
        }
        if (!channels[ch].present) {
            if (channel != 0) {
                result = SB_RESULT_EXPANDER_ERROR;
            }
            continue;
        }
        if (pin == PIN_POWER) {
            channels[ch].follow = false;  // told what to do
        }
        uint8_t out = high ? (channels[ch].output | pin) : (channels[ch].output & ~pin);
        if (!set_output(ch, out)) {
            result = SB_RESULT_EXPANDER_ERROR;
        }
    }
    return result;
}

static uint8_t all_off(void) {
    uint8_t result = SB_RESULT_OK;
    for (int ch = 0; ch < SB_CHANNELS; ch++) {
        if (!channels[ch].present) {
            continue;
        }
        channels[ch].follow = false;
        // power first, then the data lines, the same as unplugging
        if (!set_output(ch, channels[ch].output & ~PIN_POWER) || !set_output(ch, OUTPUT_OFF)) {
            result = SB_RESULT_EXPANDER_ERROR;
            continue;
        }
        channels[ch].port = 0;
    }
    return result;
}

static void put_u16(uint8_t* p, uint16_t v) {
    p[0] = v & 0xFF;
    p[1] = v >> 8;
}

static void status(uint8_t* payload, bool clear) {
    uint32_t sense = hal_vbus_sense();
    uint16_t port_vbus = 0;
    for (int port = 1; port <= SB_PORTS; port++) {
        if (sense & (1u << SB_PORT_BUS[port])) {
            port_vbus |= 1u << (port - 1);
        }
    }
    bool efuse_fault = hal_efuse_fault();
    efuse_fault_latched |= efuse_fault;
    read_faults();
    payload[SB_STATUS_FW_MAJOR] = SB_FIRMWARE_VERSION_MAJOR;
    payload[SB_STATUS_FW_MINOR] = SB_FIRMWARE_VERSION_MINOR;
    put_u16(payload + SB_STATUS_RAIL_MV, hal_rail_mv());
    payload[SB_STATUS_FLAGS] = (efuse_fault ? SB_FLAG_EFUSE_FAULT : 0) |
                               (efuse_fault_latched ? SB_FLAG_EFUSE_FAULT_LATCHED : 0);
    put_u16(payload + SB_STATUS_PORT_VBUS, port_vbus);
    payload[SB_STATUS_CHANNELS] = SB_CHANNELS;
    for (int ch = 0; ch < SB_CHANNELS; ch++) {
        channel_t* c = &channels[ch];
        uint8_t* p = payload + SB_STATUS_CHANNEL + 2 * ch;
        p[0] = c->port;
        p[1] = (c->present ? SB_CH_PRESENT : 0) |
               ((c->output & PIN_POWER) ? SB_CH_POWER : 0) |
               (!(c->output & PIN_LED_N) ? SB_CH_LED : 0) |
               (c->fault ? SB_CH_FAULT : 0) |
               (c->fault_latched ? SB_CH_FAULT_LATCHED : 0) |
               (c->follow ? SB_CH_FOLLOW : 0);
        if (clear) {
            c->fault_latched = c->fault;
        }
    }
    if (clear) {
        efuse_fault_latched = efuse_fault;
    }
}

static uint8_t handle(const uint8_t* request, uint8_t* payload) {
    const uint8_t* arg = request + SB_PAYLOAD_OFFSET;
    switch (request[1]) {
        case SB_CMD_GET_STATUS:
            status(payload, arg[0] & 1);
            return SB_RESULT_OK;
        case SB_CMD_CONNECT:
            if (arg[0] < 1 || arg[0] > SB_CHANNELS) {
                return SB_RESULT_BAD_ARGUMENT;
            }
            return connect(arg[0] - 1, arg[1]);
        case SB_CMD_POWER:
            if (arg[1] > 1) {
                return SB_RESULT_BAD_ARGUMENT;
            }
            return set_pin(arg[0], PIN_POWER, arg[1]);
        case SB_CMD_LED:
            if (arg[1] > 1) {
                return SB_RESULT_BAD_ARGUMENT;
            }
            return set_pin(arg[0], PIN_LED_N, !arg[1]);
        case SB_CMD_ALL_OFF:
            return all_off();
        case SB_CMD_FOLLOW: {
            if (arg[0] > SB_CHANNELS || arg[1] > 1) {
                return SB_RESULT_BAD_ARGUMENT;
            }
            uint8_t result = SB_RESULT_OK;
            for (int ch = 0; ch < SB_CHANNELS; ch++) {
                if (arg[0] != 0 && ch != arg[0] - 1) {
                    continue;
                }
                if (!channels[ch].present) {
                    if (arg[0] != 0) {
                        result = SB_RESULT_EXPANDER_ERROR;
                    }
                    continue;
                }
                if (arg[1]) {
                    start_following(ch);
                } else {
                    channels[ch].follow = false;
                }
            }
            follow();
            return result;
        }
        case SB_CMD_BOOTLOADER:
            if (memcmp(arg, "BOOT", 4) != 0) {
                return SB_RESULT_BAD_ARGUMENT;
            }
            bootloader_requested = true;
            return SB_RESULT_OK;
        default:
            return SB_RESULT_BAD_COMMAND;
    }
}

void sb_handle_request(const uint8_t* request, uint8_t* response) {
    uint32_t crc;
    memcpy(&crc, request + SB_CRC_OFFSET, 4);
    memset(response, 0, SB_REPORT_SIZE);
    response[0] = SB_PROTOCOL_VERSION;
    response[1] = request[1];
    response[2] = request[2];
    if (crc != crc32(request, SB_CRC_OFFSET)) {
        response[3] = SB_RESULT_BAD_CRC;
    } else if (request[0] != SB_PROTOCOL_VERSION) {
        response[3] = SB_RESULT_BAD_VERSION;
    } else {
        response[3] = handle(request, response + SB_PAYLOAD_OFFSET);
        // a channel moved or disconnected: its power right away
        follow();
    }
    crc = crc32(response, SB_CRC_OFFSET);
    memcpy(response + SB_CRC_OFFSET, &crc, 4);
    memcpy(last_response, response, SB_REPORT_SIZE);
}

const uint8_t* sb_last_response(void) {
    return last_response;
}

bool sb_bootloader_requested(void) {
    return bootloader_requested;
}
