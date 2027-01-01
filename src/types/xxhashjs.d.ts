declare module 'xxhashjs/lib/xxhash64.js' {
  interface XXH64Result {
    toString(radix?: number): string;
  }

  function h64(value: string, seed: number): XXH64Result;

  export default h64;
}
