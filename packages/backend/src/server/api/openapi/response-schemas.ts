/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { Schema } from '@/misc/json-schema.js';

// Rolldown の endpointRegistryPlugin が分離した meta.res をここに格納する
// Vitest や tsc で直接読み込む場合は gen-spec 側で元の meta.res を参照する
export const responseSchemas = new Map<string, Schema>();
