export function positiveInteger(value: number | undefined, fallback: number, name: string): number {
    const result = value ?? fallback;
    if (!Number.isSafeInteger(result) || result < 1 || result > 0xffffffff) {
        throw new Error(`${name} must be a positive integer no greater than 4294967295`);
    }
    return result;
}

export function hpccScan(name: string): string {
    if (!name || name.includes("\0")) throw new Error("A non-empty logical file name without NUL characters is required");
    return `hpcc_scan('${name.replace(/'/g, "''")}')`;
}

export function previewSQL(name: string, limit: number): string {
    return `SELECT * FROM ${hpccScan(name)} LIMIT ${positiveInteger(limit, 1000, "limit")}`;
}
