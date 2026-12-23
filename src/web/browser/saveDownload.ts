export function saveDownload(file: Blob, filename: string) {
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    return { url, filename };
}
