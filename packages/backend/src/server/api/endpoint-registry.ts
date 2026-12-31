/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as endpointsObject from './endpoint-list.js';
import type { Schema } from '@/misc/json-schema.js';
import type { Endpoint } from './endpoint-base.js';
import type { IEndpoint, IEndpointMeta } from './endpoints.js';
import type { Type } from '@nestjs/common';

export interface EndpointHandler {
	exec(this: void, ...args: Parameters<Endpoint<IEndpointMeta, Schema>['exec']>): Promise<unknown>;
}

export type RegisteredEndpoint = IEndpoint & { handler: Type<EndpointHandler> };

// Vitest や tsc で直接読み込む場合の実装。Rolldown では endpointRegistryPlugin が同じ配列を静的に生成する
export const endpointRegistry: RegisteredEndpoint[] = Object.entries(endpointsObject).map(([name, ep]) => ({
	name,
	handler: ep.default,
	meta: ep.meta ?? {},
	params: ep.paramDef,
}));
