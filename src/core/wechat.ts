/** 微信内置浏览器检测与兜底文案（纯函数，便于单测）。 */

export const WECHAT_DOWNLOAD_HINT =
  '微信内若无法直接下载，请点右上角「在浏览器打开」，或点击下载后长按图片保存';

export function isWeChatBrowser(userAgent: string): boolean {
  return /MicroMessenger/i.test(userAgent);
}
