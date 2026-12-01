// Copyright (c) 2026 Jacek Fedorynski
// SPDX-License-Identifier: MIT

#ifndef CRC32_H
#define CRC32_H

#include <stddef.h>
#include <stdint.h>

// The usual CRC-32 (zlib's, Python's zlib.crc32)
uint32_t crc32(const uint8_t* buf, size_t len);

#endif
