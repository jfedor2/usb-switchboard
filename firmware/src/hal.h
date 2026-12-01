// Copyright (c) 2026 Jacek Fedorynski
// SPDX-License-Identifier: MIT

// What switchboard.c needs from the hardware. hal_pico.c implements it on
// the board, test/fake_hal.c on a PC.

#ifndef HAL_H
#define HAL_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// the board's pins (hal_pico.c only)
void hal_init(void);
// bus 0: I2C0 (channels 1-6), bus 1: I2C1 (channels 7-12)
bool hal_i2c_write(int bus, uint8_t addr, const uint8_t* data, size_t len);
bool hal_i2c_read_reg(int bus, uint8_t addr, uint8_t reg, uint8_t* value);
// bit b: VBUS present on bus b (the hardware's bus index, GP4 + b)
uint32_t hal_vbus_sense(void);
bool hal_efuse_fault(void);
uint16_t hal_rail_mv(void);
// an expander's input changed (INT#, shared by all of them)
bool hal_expander_int(void);
uint32_t hal_millis(void);

#endif
