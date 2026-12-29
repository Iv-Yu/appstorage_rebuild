/**
 * WhatsApp Integration Provider Interface
 * FieldOps IT Inventory - Single Consolidated WhatsApp Gateway Module
 */

export type { WaPhoneFormat } from '../../utils/phoneUtils';

export type WaWebhookAuthMode = 'bearer' | 'raw' | 'x-api-key' | 'none';

export interface SendMessageOptions {
  typing?: boolean;
  typingDurationSeconds?: number;
  typingWpm?: number;
  isOtp?: boolean;
}

export interface SendMediaOptions {
  caption?: string;
}

export interface SendResult {
  success: boolean;
  details: string;
  httpStatus?: number;
  messageId?: string;
  usedNativeTyping?: boolean;
  isConfigError?: boolean;
  isTimeout?: boolean;
  retryable?: boolean;
}

export interface WaGroupInfo {
  id: string;
  name: string;
  participantsCount?: number;
}

export interface ListGroupsResult {
  success: boolean;
  groups: WaGroupInfo[];
  details: string;
  httpStatus?: number;
  isConfigError?: boolean;
}

export interface WhatsAppProvider {
  sendMessage(to: string, text: string, options?: SendMessageOptions): Promise<SendResult>;
  sendImageUrl?(to: string, imageUrl: string, options?: SendMediaOptions): Promise<SendResult>;
  listGroups?(): Promise<ListGroupsResult>;
}
