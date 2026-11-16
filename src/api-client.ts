import { AsyncLocalStorage } from 'node:async_hooks';
import type { ApiResponse } from './types.js';

declare const __PACKAGE_VERSION__: string;

const API_BASE_URL = (process.env.MCP_API_URL || 'https://api.nana800.io').replace(/\/+$/, '');
const ANALYTICS_API_BASE_URL = (process.env.MCP_ANALYTICS_API_URL || 'https://api.analytics.nana800.io').replace(/\/+$/, '');
const API_KEY_HEADER = 'x-nana-api-key';
const REQUEST_TIMEOUT_MS = 30000;
const MAX_ERROR_TEXT_LENGTH = 2000;
const MAX_CLIENT_HEADER_LENGTH = 100;
const PACKAGE_NAME = 'nana800-mcp-server';

const DEFAULT_PROJECT_ID = process.env.MCP_PROJECT_ID || '';
const DEFAULT_SCHEME_ID = process.env.MCP_SCHEME_ID || '';
const DEFAULT_ANALYTICS_ORG_ID = process.env.MCP_ANALYTICS_ORG_ID || '';

export const getProjectId = (providedId?: string): string => {
  const id = providedId || DEFAULT_PROJECT_ID;
  if (!id) {
    throw new Error('project_id is required. Provide it as parameter or set MCP_PROJECT_ID env variable');
  }
  return id;
};

export const getSchemeId = (providedId?: string): string => {
  const id = providedId || DEFAULT_SCHEME_ID;
  if (!id) {
    throw new Error('scheme_id is required. Provide it as parameter or set MCP_SCHEME_ID env variable');
  }
  return id;
};

export const getAnalyticsOrgId = (providedId?: string): string => {
  const id = providedId || DEFAULT_ANALYTICS_ORG_ID;
  if (!id) {
    throw new Error('org_id is required. Provide it as parameter or set MCP_ANALYTICS_ORG_ID env variable');
  }
  return id;
};

type ClientInfo = { name?: string; version?: string } | undefined;

const toolNameStorage = new AsyncLocalStorage<string>();
let getClientInfo: () => ClientInfo = () => undefined;

/**
 * Runs a tool handler so that every API request it makes carries the tool name
 */
export const runWithToolName = <T>(toolName: string, handler: () => T): T => toolNameStorage.run(toolName, handler);

/**
 * The MCP client (Claude, Cursor, ChatGPT...) tells its name when it connects, the requests carry it
 */
export const setClientInfoGetter = (getter: () => ClientInfo) => {
  getClientInfo = getter;
};

//header values must be printable ASCII
const toHeaderValue = (value: string | undefined): string =>
  String(value || '')
    .replace(/[^\x20-\x7E]/g, '')
    .trim()
    .slice(0, MAX_CLIENT_HEADER_LENGTH);

/**
 * Marks requests as made through MCP, so nana800 analytics tells MCP work from the web app and direct API calls
 */
export const getClientHeaders = (): Record<string, string> => {
  const clientInfo = getClientInfo();
  const aiClient = toHeaderValue(clientInfo?.name);
  const aiClientVersion = toHeaderValue(clientInfo?.version);
  const toolName = toHeaderValue(toolNameStorage.getStore());
  const headers: Record<string, string> = {
    'x-nana-client': 'mcp',
    'x-nana-client-version': __PACKAGE_VERSION__,
    'User-Agent': `${PACKAGE_NAME}/${__PACKAGE_VERSION__} (node ${process.version}${aiClient ? `; ${aiClient}` : ''})`,
  };
  if (aiClient) headers['x-nana-ai-client'] = aiClient;
  if (aiClientVersion) headers['x-nana-ai-client-version'] = aiClientVersion;
  if (toolName) headers['x-nana-mcp-tool'] = toolName;
  return headers;
};

/**
 * Builds an API path and encodes every interpolated value as one path segment,
 * so an id like "../other" can not point the request to another endpoint
 */
export const apiPath = (strings: TemplateStringsArray, ...values: string[]): string => {
  return strings.reduce((path, part, index) => path + part + (index < values.length ? encodeURIComponent(values[index]) : ''), '');
};

type RequestOptions = {
  query?: Record<string, string | number | undefined>;
  body?: Record<string, unknown>;
};

const getErrorMessage = (error: unknown): string => {
  if (error instanceof Error) {
    return error.name === 'TimeoutError' || error.name === 'AbortError' ? `request timed out after ${REQUEST_TIMEOUT_MS / 1000}s` : error.message;
  }
  return 'Unknown error';
};

export class ApiClient {
  private apiKey: string;
  private baseUrl: string;
  constructor(apiKey: string, baseUrl: string) {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl;
  }
  get<T>(path: string, queryParams?: Record<string, string | number | undefined>): Promise<ApiResponse<T>> {
    return this.request<T>('GET', path, { query: queryParams });
  }
  post<T>(path: string, body?: Record<string, unknown>): Promise<ApiResponse<T>> {
    return this.request<T>('POST', path, { body });
  }
  put<T>(path: string, body?: Record<string, unknown>): Promise<ApiResponse<T>> {
    return this.request<T>('PUT', path, { body });
  }
  delete<T>(path: string): Promise<ApiResponse<T>> {
    return this.request<T>('DELETE', path, {});
  }
  private async request<T>(method: string, path: string, { query, body }: RequestOptions): Promise<ApiResponse<T>> {
    try {
      const url = new URL(`${this.baseUrl}${path}`);
      if (query) {
        Object.entries(query).forEach(([key, value]) => {
          if (value !== undefined) {
            url.searchParams.append(key, String(value));
          }
        });
      }
      const response = await fetch(url.toString(), {
        method,
        headers: {
          ...getClientHeaders(),
          [API_KEY_HEADER]: this.apiKey,
          'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const text = await response.text();
      if (!response.ok) {
        return { success: false, error: `HTTP ${response.status}: ${text.slice(0, MAX_ERROR_TEXT_LENGTH)}` };
      }
      if (!text) {
        return { success: true, data: null as T };
      }
      try {
        return { success: true, data: JSON.parse(text) as T };
      } catch {
        return { success: true, data: text as T };
      }
    } catch (error) {
      return { success: false, error: getErrorMessage(error) };
    }
  }
}

let apiClientInstance: ApiClient | null = null;
let analyticsApiClientInstance: ApiClient | null = null;

const getApiKey = (): string => {
  const apiKey = process.env.MCP_API_KEY;
  if (!apiKey) {
    throw new Error('MCP_API_KEY environment variable is not set');
  }
  return apiKey;
};

export const getApiClient = (): ApiClient => {
  if (!apiClientInstance) {
    apiClientInstance = new ApiClient(getApiKey(), API_BASE_URL);
  }
  return apiClientInstance;
};

export const getAnalyticsApiClient = (): ApiClient => {
  if (!analyticsApiClientInstance) {
    analyticsApiClientInstance = new ApiClient(getApiKey(), ANALYTICS_API_BASE_URL);
  }
  return analyticsApiClientInstance;
};
