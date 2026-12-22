/*
 * SPDX-FileCopyrightText: Ebise Lutica and GitHub Contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { getMyProfile } from './tools/get-my-profile.js';
import type { McpTool } from './define-tool.js';

/** `/mcp` で提供するツールの一覧 */
export const mcpTools: readonly McpTool[] = [
	getMyProfile,
];
