// What: the one error the sniff and the two walkers throw, and the sentences it carries (UPLOADS-SPEC F1c, the
// "These end the upload" list, and the thumbnail route's 400). Every refusal of a picture is one of these codes.
// Why here and not in packages/shared: F1a (a separate builder, at the same time) adds the files sentences and
// FILE_LIMITS to packages/shared; adding these there too would collide with that contract. When F1a is merged, these
// constants can move into packages/shared beside the others with no change to their words.
// How to tell it works: walk.test.ts checks every code and sentence; the fuzz loop there checks that nothing else is
// ever thrown for a hostile file.
// Stale when: the spec's sentences change, or F1a lands the same sentences in packages/shared (then import them).

/** 415: the bytes are not a JPEG or a PNG (nor a GIF or WebP). */
export const NOT_A_PICTURE = "Only pictures for now (JPEG or PNG). Other files are coming; share a link for the moment.";
/** 415: a GIF or a WebP, recognised only to say this (F1i makes them real). */
export const PICTURE_COMING = "GIF and WebP pictures are coming soon. Save it as a JPEG or PNG, or share a link.";
/** 400: anything the walker doubts: truncated, a bad CRC, a broken structure, an unsupported variant. */
export const PICTURE_UNREADABLE = "That picture couldn't be read. Save it again as JPEG or PNG and try once more.";
/** 400: more than PICTURE_MAX_SIDE pixels on a side, read from the header, nothing decoded. */
export const pictureTooBig = (width: number, height: number) =>
  `That picture is ${width} x ${height} pixels. Pictures can be up to 4096 on a side; make it smaller and try again.`;
/** 400: an EXIF orientation of 2 to 8 (JPEG APP1 or PNG eXIf), read before the block is dropped. */
export const PICTURE_SIDEWAYS =
  "That picture is stored turned on its side. Add it with the + button here, or rotate it and save it again.";
/** 400: an APNG (acTL, fcTL or fdAT). */
export const PICTURE_ANIMATED = "Animated pictures are coming soon. Add a still picture or share a link.";
/** 400 on PUT /uploads/:id/thumb: every refusal of a thumbnail is this one sentence. */
export const THUMB_BAD = "A thumbnail is a still JPEG or PNG picture up to 480 pixels on a side";

/** The largest picture, in pixels on a side (the limits table; F1a's files/limits.ts holds the same number). */
export const PICTURE_MAX_SIDE = 4096;
/** The largest thumbnail, in pixels on a side. */
export const THUMB_MAX_SIDE = 480;

export type RefusalCode = "not-a-picture" | "coming-soon" | "unreadable" | "too-big" | "sideways" | "animated" | "thumbnail";

const STATUS: Record<RefusalCode, 400 | 415> = {
  "not-a-picture": 415,
  "coming-soon": 415,
  unreadable: 400,
  "too-big": 400,
  sideways: 400,
  animated: 400,
  thumbnail: 400,
};

/**
 * A refused picture. `status` and `message` are the HTTP answer as the spec words it; `code` is for the caller and
 * the tests. Nothing about the file's contents is ever put in the message except the two dimensions of `too-big`.
 */
export class FileRefusal extends Error {
  readonly status: 400 | 415;
  constructor(
    readonly code: RefusalCode,
    message: string,
  ) {
    super(message);
    this.name = "FileRefusal";
    this.status = STATUS[code];
  }
}

export const refuse = {
  notAPicture: () => new FileRefusal("not-a-picture", NOT_A_PICTURE),
  coming: () => new FileRefusal("coming-soon", PICTURE_COMING),
  unreadable: () => new FileRefusal("unreadable", PICTURE_UNREADABLE),
  tooBig: (width: number, height: number) => new FileRefusal("too-big", pictureTooBig(width, height)),
  sideways: () => new FileRefusal("sideways", PICTURE_SIDEWAYS),
  animated: () => new FileRefusal("animated", PICTURE_ANIMATED),
  thumbnail: () => new FileRefusal("thumbnail", THUMB_BAD),
};

export function isFileRefusal(e: unknown): e is FileRefusal {
  return e instanceof FileRefusal;
}
