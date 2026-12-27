const SAMPLE_XMP_XML =
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description exif:GPSLatitude="37,46.5N" xmlns:exif="http://ns.adobe.com/exif/1.0/"/></rdf:RDF></x:xmpmeta>';

export function injectJpegXmpSegment(jpeg: Buffer): Buffer {
  const xmpPayload = Buffer.concat([
    Buffer.from("http://ns.adobe.com/xap/1.0/\0", "utf-8"),
    Buffer.from(SAMPLE_XMP_XML, "utf-8"),
  ]);

  const length = xmpPayload.byteLength + 2;
  const header = Buffer.from([0xff, 0xe1, (length >> 8) & 0xff, length & 0xff]);

  return Buffer.concat([
    jpeg.subarray(0, 2),
    header,
    xmpPayload,
    jpeg.subarray(2),
  ]);
}

export function injectWebpXmpChunk(webp: Buffer): Buffer {
  const xmpBuf = Buffer.from(SAMPLE_XMP_XML, "utf-8");
  const pad = xmpBuf.byteLength & 1;
  const header = Buffer.alloc(8);
  header.write("XMP ", 0, "ascii");
  header.writeUInt32LE(xmpBuf.byteLength, 4);

  const xmpChunk = pad
    ? Buffer.concat([header, xmpBuf, Buffer.from([0])])
    : Buffer.concat([header, xmpBuf]);

  const out = Buffer.concat([webp, xmpChunk]);
  out.writeUInt32LE(out.byteLength - 8, 4);

  if (out.toString("ascii", 12, 16) === "VP8X") {
    out.writeUInt8(out.readUInt8(20) | 0x04, 20);
  }

  return out;
}
