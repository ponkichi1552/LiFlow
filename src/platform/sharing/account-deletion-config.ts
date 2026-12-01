export const accountDeletionEnabled = process.env.EXPO_PUBLIC_LIFLOW_ACCOUNT_DELETION === '1'
  && Boolean(process.env.EXPO_PUBLIC_SHARING_ACCOUNT_DEVICE_API_URL?.trim());
