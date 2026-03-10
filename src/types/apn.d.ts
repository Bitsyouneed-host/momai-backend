declare module 'apn' {
  interface ProviderOptions {
    token?: {
      key: string;
      keyId: string;
      teamId: string;
    };
    cert?: string;
    key?: string;
    ca?: string[];
    pfx?: string;
    passphrase?: string;
    production?: boolean;
    rejectUnauthorized?: boolean;
    connectionRetryLimit?: number;
  }

  interface NotificationAlertOptions {
    title?: string;
    subtitle?: string;
    body?: string;
    'title-loc-key'?: string;
    'title-loc-args'?: string[];
    'action-loc-key'?: string;
    'loc-key'?: string;
    'loc-args'?: string[];
    'launch-image'?: string;
  }

  class Notification {
    alert: string | NotificationAlertOptions;
    badge?: number;
    sound?: string;
    contentAvailable?: boolean;
    mutableContent?: boolean;
    payload?: Record<string, unknown>;
    topic?: string;
    priority?: number;
    collapseId?: string;
    expiry?: number;
    pushType?: 'alert' | 'background' | 'voip' | 'complication' | 'fileprovider' | 'mdm';
    threadId?: string;
  }

  interface ResponseFailure {
    device: string;
    status?: string;
    response?: {
      reason: string;
      timestamp?: number;
    };
  }

  interface ResponseSent {
    device: string;
  }

  interface Responses {
    sent: ResponseSent[];
    failed: ResponseFailure[];
  }

  class Provider {
    constructor(options: ProviderOptions);
    send(notification: Notification, recipients: string | string[]): Promise<Responses>;
    shutdown(): void;
  }

  export { Provider, Notification, ProviderOptions, Responses, ResponseFailure, ResponseSent, NotificationAlertOptions };
  export default { Provider, Notification };
}
