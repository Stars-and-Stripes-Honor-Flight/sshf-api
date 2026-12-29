import yazl from 'yazl';

/**
 * Build a ZIP archive buffer from a map of entry path to UTF-8 string or Buffer.
 * @param {Record<string, string | Buffer>} files
 * @returns {Promise<Buffer>}
 */
export function buildZipBuffer(files) {
    return new Promise((resolve, reject) => {
        const zipfile = new yazl.ZipFile();
        const chunks = [];
        zipfile.outputStream.on('data', (chunk) => chunks.push(chunk));
        zipfile.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
        zipfile.outputStream.on('error', reject);

        const paths = Object.keys(files).sort((a, b) => a.localeCompare(b));
        for (const path of paths) {
            const content = files[path];
            const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
            zipfile.addBuffer(buf, path);
        }
        zipfile.end();
    });
}