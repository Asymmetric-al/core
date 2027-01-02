import { z } from "zod";

const BLOCK_BYTES = 64;
const LENGTH_OFFSET = 56;
const WORD = 4;

const INITIAL_WORDS = [
  0x6a_09_e6_67, 0xbb_67_ae_85, 0x3c_6e_f3_72, 0xa5_4f_f5_3a, 0x51_0e_52_7f,
  0x9b_05_68_8c, 0x1f_83_d9_ab, 0x5b_e0_cd_19,
];

const ROUND_WORDS = [
  0x42_8a_2f_98, 0x71_37_44_91, 0xb5_c0_fb_cf, 0xe9_b5_db_a5, 0x39_56_c2_5b,
  0x59_f1_11_f1, 0x92_3f_82_a4, 0xab_1c_5e_d5, 0xd8_07_aa_98, 0x12_83_5b_01,
  0x24_31_85_be, 0x55_0c_7d_c3, 0x72_be_5d_74, 0x80_de_b1_fe, 0x9b_dc_06_a7,
  0xc1_9b_f1_74, 0xe4_9b_69_c1, 0xef_be_47_86, 0x0f_c1_9d_c6, 0x24_0c_a1_cc,
  0x2d_e9_2c_6f, 0x4a_74_84_aa, 0x5c_b0_a9_dc, 0x76_f9_88_da, 0x98_3e_51_52,
  0xa8_31_c6_6d, 0xb0_03_27_c8, 0xbf_59_7f_c7, 0xc6_e0_0b_f3, 0xd5_a7_91_47,
  0x06_ca_63_51, 0x14_29_29_67, 0x27_b7_0a_85, 0x2e_1b_21_38, 0x4d_2c_6d_fc,
  0x53_38_0d_13, 0x65_0a_73_54, 0x76_6a_0a_bb, 0x81_c2_c9_2e, 0x92_72_2c_85,
  0xa2_bf_e8_a1, 0xa8_1a_66_4b, 0xc2_4b_8b_70, 0xc7_6c_51_a3, 0xd1_92_e8_19,
  0xd6_99_06_24, 0xf4_0e_35_85, 0x10_6a_a0_70, 0x19_a4_c1_16, 0x1e_37_6c_08,
  0x27_48_77_4c, 0x34_b0_bc_b5, 0x39_1c_0c_b3, 0x4e_d8_aa_4a, 0x5b_9c_ca_4f,
  0x68_2e_6f_f3, 0x74_8f_82_ee, 0x78_a5_63_6f, 0x84_c8_78_14, 0x8c_c7_02_08,
  0x90_be_ff_fa, 0xa4_50_6c_eb, 0xbe_f9_a3_f7, 0xc6_71_78_f2,
];

function wordsView(words: readonly number[]): DataView {
  const view = new DataView(new ArrayBuffer(words.length * WORD));

  for (const [index, word] of words.entries()) {
    view.setUint32(index * WORD, word);
  }

  return view;
}

const ROUNDS = wordsView(ROUND_WORDS);

export const sha256StateSchema = z
  .object({
    h: z.array(z.number().int().min(0).max(0xff_ff_ff_ff)).length(8),
    totalBytes: z.number().int().nonnegative(),
    tailHex: z.string().regex(/^(?:[\da-f]{2})*$/),
  })
  .refine(
    ({ totalBytes, tailHex }) =>
      tailHex.length === (totalBytes % BLOCK_BYTES) * 2,
  );

export type Sha256State = z.infer<typeof sha256StateSchema>;

const rotated = (word: number, bits: number) =>
  (word >>> bits) | (word << (32 - bits));

function compress(
  words: DataView,
  schedule: DataView,
  bytes: DataView,
  offset: number,
): void {
  for (let at = 0; at < 64; at += WORD) {
    schedule.setInt32(at, bytes.getInt32(offset + at));
  }

  for (let at = 64; at < 256; at += WORD) {
    const early = schedule.getInt32(at - 60);
    const late = schedule.getInt32(at - 8);

    schedule.setInt32(
      at,
      schedule.getInt32(at - 64) +
        (rotated(early, 7) ^ rotated(early, 18) ^ (early >>> 3)) +
        schedule.getInt32(at - 28) +
        (rotated(late, 17) ^ rotated(late, 19) ^ (late >>> 10)),
    );
  }

  let a = words.getInt32(0);
  let b = words.getInt32(4);
  let c = words.getInt32(8);
  let d = words.getInt32(12);
  let e = words.getInt32(16);
  let f = words.getInt32(20);
  let g = words.getInt32(24);
  let h = words.getInt32(28);

  for (let at = 0; at < 256; at += WORD) {
    const first =
      (h +
        (rotated(e, 6) ^ rotated(e, 11) ^ rotated(e, 25)) +
        ((e & f) ^ (~e & g)) +
        ROUNDS.getInt32(at) +
        schedule.getInt32(at)) >>>
      0;

    const second =
      (rotated(a, 2) ^ rotated(a, 13) ^ rotated(a, 22)) +
      ((a & b) ^ (a & c) ^ (b & c));

    h = g;
    g = f;
    f = e;
    e = (d + first) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (first + second) >>> 0;
  }

  for (const [index, word] of [a, b, c, d, e, f, g, h].entries()) {
    words.setInt32(index * WORD, words.getInt32(index * WORD) + word);
  }
}

export class ResumableSha256 {
  private readonly words: DataView;
  private readonly schedule = new DataView(new ArrayBuffer(256));
  private readonly tail = new Uint8Array(BLOCK_BYTES);
  private totalBytes: number;

  constructor(state?: Sha256State) {
    this.words = wordsView(state?.h ?? INITIAL_WORDS);
    this.tail.set(Buffer.from(state?.tailHex ?? "", "hex"));
    this.totalBytes = state?.totalBytes ?? 0;
  }

  update(bytes: Uint8Array): this {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const held = this.totalBytes % BLOCK_BYTES;
    this.totalBytes += bytes.byteLength;
    let offset = 0;

    if (held > 0) {
      const head = bytes.subarray(0, BLOCK_BYTES - held);
      this.tail.set(head, held);
      offset = head.byteLength;

      if (held + offset < BLOCK_BYTES) {
        return this;
      }

      compress(this.words, this.schedule, new DataView(this.tail.buffer), 0);
    }

    while (offset + BLOCK_BYTES <= bytes.byteLength) {
      compress(this.words, this.schedule, view, offset);
      offset += BLOCK_BYTES;
    }

    this.tail.set(bytes.subarray(offset));

    return this;
  }

  state(): Sha256State {
    return {
      h: INITIAL_WORDS.map((_word, index) =>
        this.words.getUint32(index * WORD),
      ),
      totalBytes: this.totalBytes,
      tailHex: Buffer.from(
        this.tail.subarray(0, this.totalBytes % BLOCK_BYTES),
      ).toString("hex"),
    };
  }

  digestHex(): string {
    const held = this.totalBytes % BLOCK_BYTES;
    const size = held < LENGTH_OFFSET ? BLOCK_BYTES : BLOCK_BYTES * 2;
    const ending = new Uint8Array(size);
    ending.set(this.tail.subarray(0, held));
    ending[held] = 0x80;

    const view = new DataView(ending.buffer);
    view.setUint32(size - 8, Math.floor(this.totalBytes / 2 ** 29));
    view.setUint32(size - 4, (this.totalBytes % 2 ** 29) * 8);

    const words = wordsView(this.state().h);

    for (let offset = 0; offset < size; offset += BLOCK_BYTES) {
      compress(words, this.schedule, view, offset);
    }

    return Buffer.from(words.buffer).toString("hex");
  }
}
