// Copyright (c) 2026 Jacek Fedorynski
// SPDX-License-Identifier: MIT

#ifndef SWITCHBOARD_H
#define SWITCHBOARD_H

#include <stdbool.h>
#include <stdint.h>

// Set up the expanders: everything off, then their pins as outputs.
void sb_init(void);
// Call often: picks up faults, retries expanders that didn't answer, and
// switches following channels' power (SB_CMD_FOLLOW).
void sb_task(void);
// A request (SB_REPORT_SIZE bytes, no report ID) in, its response out.
void sb_handle_request(const uint8_t* request, uint8_t* response);
// The response to the last request (SB_RESULT_NO_REQUEST before the first).
const uint8_t* sb_last_response(void);
// SB_CMD_BOOTLOADER was accepted.
bool sb_bootloader_requested(void);

// PORT_BUS[n]: port n's bus index (see tools/ports.py)
extern const uint8_t SB_PORT_BUS[17];

#endif
