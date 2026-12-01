// Copyright (c) 2026 Jacek Fedorynski
// SPDX-License-Identifier: MIT

// hal.h on the board's Pico (pins: DESIGN.md)

#include "hal.h"

#include "hardware/adc.h"
#include "hardware/gpio.h"
#include "hardware/i2c.h"
#include "pico/stdlib.h"

#define PIN_I2C0_SDA 0
#define PIN_I2C0_SCL 1
#define PIN_I2C1_SDA 2
#define PIN_I2C1_SCL 3
#define PIN_VBUS_SENSE 4  // GP4-GP19: buses 0-15
#define PIN_EFUSE_FAULT_N 20
#define PIN_INT_N 22
#define PIN_RAIL_ADC 26
#define ADC_RAIL 0

#define I2C_HZ 400000
#define I2C_TIMEOUT_US 2000

static i2c_inst_t* i2c_inst(int bus) {
    return bus == 0 ? i2c0 : i2c1;
}

void hal_init(void) {
    i2c_init(i2c0, I2C_HZ);
    i2c_init(i2c1, I2C_HZ);
    // the board has 4.7k pull-ups
    const uint pins[] = { PIN_I2C0_SDA, PIN_I2C0_SCL, PIN_I2C1_SDA, PIN_I2C1_SCL };
    for (int i = 0; i < 4; i++) {
        gpio_set_function(pins[i], GPIO_FUNC_I2C);
    }
    // VBUS sense: 22k/33k dividers, so no pulls
    for (int b = 0; b < 16; b++) {
        gpio_init(PIN_VBUS_SENSE + b);
        gpio_set_dir(PIN_VBUS_SENSE + b, GPIO_IN);
        gpio_disable_pulls(PIN_VBUS_SENSE + b);
    }
    // the eFuse's FLT# is open drain with no pull-up on the board
    gpio_init(PIN_EFUSE_FAULT_N);
    gpio_set_dir(PIN_EFUSE_FAULT_N, GPIO_IN);
    gpio_pull_up(PIN_EFUSE_FAULT_N);
    gpio_init(PIN_INT_N);
    gpio_set_dir(PIN_INT_N, GPIO_IN);
    gpio_pull_up(PIN_INT_N);
    adc_init();
    adc_gpio_init(PIN_RAIL_ADC);
    adc_select_input(ADC_RAIL);
}

bool hal_i2c_write(int bus, uint8_t addr, const uint8_t* data, size_t len) {
    return i2c_write_timeout_us(i2c_inst(bus), addr, data, len, false, I2C_TIMEOUT_US) == (int) len;
}

bool hal_i2c_read_reg(int bus, uint8_t addr, uint8_t reg, uint8_t* value) {
    return i2c_write_timeout_us(i2c_inst(bus), addr, &reg, 1, true, I2C_TIMEOUT_US) == 1 &&
           i2c_read_timeout_us(i2c_inst(bus), addr, value, 1, false, I2C_TIMEOUT_US) == 1;
}

uint32_t hal_vbus_sense(void) {
    return (gpio_get_all() >> PIN_VBUS_SENSE) & 0xFFFF;
}

bool hal_efuse_fault(void) {
    return !gpio_get(PIN_EFUSE_FAULT_N);
}

// 22k/33k divider, 3.3 V reference
uint16_t hal_rail_mv(void) {
    uint32_t sum = 0;
    for (int i = 0; i < 16; i++) {
        sum += adc_read();
    }
    return (uint64_t) sum * 3300 * (22 + 33) / (16 * 4095 * 33);
}

bool hal_expander_int(void) {
    return !gpio_get(PIN_INT_N);
}

uint32_t hal_millis(void) {
    return to_ms_since_boot(get_absolute_time());
}
