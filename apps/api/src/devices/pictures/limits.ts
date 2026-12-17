// A picture's caption and source bounds, in code points (Array.from, as bob.pictures' char_length counts):
// shared by the service that makes them and the wire's picture message (voice/protocol.ts).
export const CAPTION_MAX = 60;
export const SOURCE_MAX = 40;
