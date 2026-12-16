/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as endpointsObject from './endpoint-list.js';
import type { IEndpoint } from './endpoints.js';
import type { Type } from '@nestjs/common';

// Vitest や tsc で直接読み込む場合の実装。Rolldown では endpointRegistryPlugin が同じ配列を静的に生成する
export const endpointRegistry: (IEndpoint & { handler: Type })[] = Object.entries(endpointsObject).map(([name, ep]) => ({
	name,
	handler: ep.default,
	meta: ep.meta ?? {},
	params: ep.paramDef,
}));
