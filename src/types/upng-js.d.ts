declare module 'upng-js' {
  interface UpngImage {
    width: number;
    height: number;
    depth: number;
    ctype: number;
    frames: ArrayBuffer[];
    data: ArrayBuffer;
  }

  interface UpngApi {
    /** cnum 为 0 时无损，否则进行调色板量化。 */
    encode(imgs: ArrayBuffer[], width: number, height: number, cnum?: number, dels?: number[]): ArrayBuffer;
    decode(buffer: ArrayBuffer): UpngImage;
    toRGBA8(image: UpngImage): ArrayBuffer;
  }

  const UPNG: UpngApi;
  export default UPNG;
}
