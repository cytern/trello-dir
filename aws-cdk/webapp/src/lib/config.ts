export type ApiConfig = {
  baseUrl: string;
  apiKey: string;
};

const KEY = 'cytern_task_api_config_v1';

export function loadApiConfig(): ApiConfig {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) {
      return {
        baseUrl: 'https://task.cytern.click',
        apiKey: '',
      };
    }
    const parsed = JSON.parse(raw);
    return {
      baseUrl: String(parsed.baseUrl ?? 'https://task.cytern.click'),
      apiKey: String(parsed.apiKey ?? ''),
    };
  } catch {
    return {
      baseUrl: 'https://task.cytern.click',
      apiKey: '',
    };
  }
}

export function saveApiConfig(cfg: ApiConfig) {
  localStorage.setItem(KEY, JSON.stringify(cfg));
}

