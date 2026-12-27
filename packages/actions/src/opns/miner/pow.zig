//! The OpNS proof of work: a nonce for which the top 22 bits of the reversed
//! sha256d(pow(32) || char(1) || nonce(32)) are zero.
//!
//! The 65-byte message is two SHA-256 blocks: seed, char and the nonce's first
//! 31 bytes, then the nonce's last byte and the padding. Only 256 second blocks
//! exist, so their message schedules are computed once per instance; each first
//! block is compressed once and tried with all 256 of them, `N` at a time in
//! SIMD lanes. Of the second hash only word h7 decides, and it is known after
//! round 61.
//!
//! Built by build.sh into wasm.ts.
const std = @import("std");

const K = [64]u32{
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
};
const IV = [8]u32{
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
};

/// SIMD lanes.
const N = 4;
const V = @Vector(N, u32);

inline fn sp(x: u32) V {
    return @splat(x);
}
inline fn sh(comptime n: u5) @Vector(N, u5) {
    return @splat(n);
}
inline fn rr(x: V, comptime n: u5) V {
    return (x >> sh(n)) | (x << sh(@intCast(32 - @as(u6, n))));
}
inline fn S0(x: V) V {
    return rr(x, 2) ^ rr(x, 13) ^ rr(x, 22);
}
inline fn S1(x: V) V {
    return rr(x, 6) ^ rr(x, 11) ^ rr(x, 25);
}
inline fn s0(x: V) V {
    return rr(x, 7) ^ rr(x, 18) ^ (x >> sh(3));
}
inline fn s1(x: V) V {
    return rr(x, 17) ^ rr(x, 19) ^ (x >> sh(10));
}
inline fn ch(e: V, f: V, g: V) V {
    return g ^ (e & (f ^ g));
}
inline fn maj(a: V, b: V, c: V) V {
    return (a & b) | (c & (a | b));
}

/// Compresses the first block (one lane): the midstate.
fn compress(blk: *const [64]u8) [8]u32 {
    const rotr = std.math.rotr;
    var w: [64]u32 = undefined;
    for (0..16) |i| w[i] = std.mem.readInt(u32, blk[i * 4 ..][0..4], .big);
    for (16..64) |i| {
        const x = w[i - 15];
        const y = w[i - 2];
        w[i] = w[i - 16] +% w[i - 7] +%
            (rotr(u32, x, 7) ^ rotr(u32, x, 18) ^ (x >> 3)) +%
            (rotr(u32, y, 17) ^ rotr(u32, y, 19) ^ (y >> 10));
    }
    var s = IV;
    for (0..64) |i| {
        const t1 = s[7] +% (rotr(u32, s[4], 6) ^ rotr(u32, s[4], 11) ^ rotr(u32, s[4], 25)) +%
            ((s[4] & s[5]) ^ (~s[4] & s[6])) +% K[i] +% w[i];
        const t2 = (rotr(u32, s[0], 2) ^ rotr(u32, s[0], 13) ^ rotr(u32, s[0], 22)) +%
            ((s[0] & s[1]) ^ (s[0] & s[2]) ^ (s[1] & s[2]));
        // The copy is needed: the literal is written in place, so it would read
        // words of `s` it has already replaced.
        const o = s;
        s = .{ t1 +% t2, o[0], o[1], o[2], o[3] +% t1, o[4], o[5], o[6] };
    }
    var out: [8]u32 = undefined;
    for (0..8) |i| out[i] = IV[i] +% s[i];
    return out;
}

/// Word h7 of the second hash, of a 32-byte message `st`.
inline fn second(st: [8]V) V {
    @setEvalBranchQuota(100000);
    var w: [16]V = undefined;
    for (0..8) |i| w[i] = st[i];
    w[8] = sp(0x80000000);
    for (9..15) |i| w[i] = sp(0);
    w[15] = sp(256);
    var a = sp(IV[0]);
    var b = sp(IV[1]);
    var c = sp(IV[2]);
    var d = sp(IV[3]);
    var e = sp(IV[4]);
    var f = sp(IV[5]);
    var g = sp(IV[6]);
    var h = sp(IV[7]);
    // e after round 60 is h after round 63.
    inline for (0..61) |i| {
        if (i >= 16) w[i & 15] = w[i & 15] +% s1(w[(i + 14) & 15]) +% w[(i + 9) & 15] +% s0(w[(i + 1) & 15]);
        const t1 = h +% S1(e) +% ch(e, f, g) +% sp(K[i]) +% w[i & 15];
        const t2 = S0(a) +% maj(a, b, c);
        h = g;
        g = f;
        f = e;
        e = d +% t1;
        d = c;
        c = b;
        b = a;
        a = t1 +% t2;
    }
    return e +% sp(IV[7]);
}

/// h7 is hash bytes 28..31, big endian: bytes 31 and 30 and the top 6 bits of
/// byte 29 must be zero.
const MASK: u32 = 0x00fcffff;

/// Message schedule plus round constants of the 256 second blocks.
var tab: [256 / N][64]V = undefined;
var tab_made = false;

fn makeTab() void {
    for (0..256 / N) |j| {
        var w: [64]V = undefined;
        for (0..16) |i| w[i] = sp(0);
        var l: [N]u32 = undefined;
        for (0..N) |k| l[k] = (@as(u32, @intCast(j * N + k)) << 24) | 0x800000;
        w[0] = l;
        w[15] = sp(65 * 8);
        for (16..64) |i| w[i] = w[i - 16] +% s0(w[i - 15]) +% w[i - 7] +% s1(w[i - 2]);
        for (0..64) |i| tab[j][i] = w[i] +% sp(K[i]);
    }
    tab_made = true;
}

/// seed 0..32, char 32, nonce 33..65.
var buf: [128]u8 align(16) = undefined;

export fn ptr() [*]u8 {
    return &buf;
}

/// Tries `count` x 256 nonces: a counter in nonce[20..28) and all values of
/// nonce[31]. 0: none found (the buffer holds where to go on); otherwise the
/// nonce is in the buffer.
export fn search(count: u32) i32 {
    @setEvalBranchQuota(100000);
    if (!tab_made) makeTab();
    var n: u32 = 0;
    while (n < count) : (n += 1) {
        const counter = std.mem.readInt(u64, buf[33 + 20 ..][0..8], .little) +% 1;
        std.mem.writeInt(u64, buf[33 + 20 ..][0..8], counter, .little);
        const mid = compress(buf[0..64]);
        for (0..256 / N) |j| {
            var a = sp(mid[0]);
            var b = sp(mid[1]);
            var c = sp(mid[2]);
            var d = sp(mid[3]);
            var e = sp(mid[4]);
            var f = sp(mid[5]);
            var g = sp(mid[6]);
            var h = sp(mid[7]);
            const t = &tab[j];
            inline for (0..64) |i| {
                const t1 = h +% S1(e) +% ch(e, f, g) +% t[i];
                const t2 = S0(a) +% maj(a, b, c);
                h = g;
                g = f;
                f = e;
                e = d +% t1;
                d = c;
                c = b;
                b = a;
                a = t1 +% t2;
            }
            const m = second(.{
                a +% sp(mid[0]), b +% sp(mid[1]), c +% sp(mid[2]), d +% sp(mid[3]),
                e +% sp(mid[4]), f +% sp(mid[5]), g +% sp(mid[6]), h +% sp(mid[7]),
            }) & sp(MASK);
            if (@reduce(.Or, m == sp(0))) {
                const lanes: [N]u32 = m;
                for (0..N) |k| if (lanes[k] == 0) {
                    buf[64] = @intCast(j * N + k);
                    return @intCast(n + 1);
                };
            }
        }
    }
    return 0;
}
