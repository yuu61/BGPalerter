import type {NonEmptyArray} from "../shared/collections";

export class Path {
    declare value: AS[];

    constructor(listAS: AS[]) {
        this.value = listAS;
    }

    getFirst(): AS | null {
        return this.value[0] ?? null;
    }

    getLast(): AS | null {
        return this.value.at(-1) ?? null;
    }

    length() {
        return this.value.length;
    }

    toString() {
        return JSON.stringify(this.toJSON());
    }

    getValues() {
        return this.value.map(i => i.getValue());
    }

    toJSON() {
        return this.getValues();
    }

    _hasLoop(arr: number[]): boolean {
        const seen = new Set();
        for (const [i, asn] of arr.entries()) {
            if (seen.has(asn) && asn !== arr[i - 1]) {
                return true;
            }
            seen.add(asn);
        }

        return false;
    }

    getSimplePath(): number[] {
        return this.value.flatMap(i => i.numbers?.[0]);
    }

    getNeighbors(of: AS): [AS | null, AS | null] {
        const simplePath = this.getSimplePath();

        if (this._hasLoop(simplePath)) {
            // Skip BGP loops
            return [null, null];
        }

        const path = [...new Set(simplePath)].slice(1); // Remove duplicates and peer

        const [asn] = of.numbers;
        const i = path.indexOf(asn);

        if (i >= 0) {
            const left = path[i - 1];
            const right = path[i + 1];

            return [left ? new AS(left) : null, right ? new AS(right) : null];
        }
        return [null, null];
    }

    includes(asn: AS): boolean {
        return this.value.some(i => i.includes(asn));
    }
}

export class AS {
    static _instances: Record<string, AS> = {};

    declare numbers: NonEmptyArray<number>; // Otherwise it is not valid, and the constructor throws
    declare _isSet: boolean;
    declare _valid: boolean | null;

    constructor(numbers: number | string | (number | string)[]) {
        this.numbers = (Array.isArray(numbers) ? numbers : [numbers]) as NonEmptyArray<number>; // Validated below
        this._isSet = this.numbers.length > 1;
        this._valid = null;

        if (this.isValid()) {
            this.numbers = this.numbers.map(Number) as NonEmptyArray<number>;

            const key = this.numbers.join("-");
            if (AS._instances[key]) {
                // biome-ignore lint/correctness/noConstructorReturn: there is only one instance for each AS
                return AS._instances[key];
            }

            AS._instances[key] = this;
        } else {
            throw new Error("Not valid AS number");
        }
    }

    getId(): number | string {
        return this.numbers.length === 1 ? this.numbers[0] : this.numbers.sort().join("-");
    }

    isValid(): boolean {
        if (this._valid === null) {
            this._valid =
                this.numbers.length > 0 &&
                this.numbers.every(asn => {
                    try {
                        // asn can be a string, parseInt and Number give the same result only if it is a decimal integer
                        const intAsn = Number.parseInt(String(asn), 10);

                        return intAsn === Number(asn) && intAsn >= 0 && intAsn <= 4294967295;
                    } catch {
                        return false;
                    }
                }) &&
                new Set(this.numbers.map(Number)).size === this.numbers.length;
        }

        return this._valid;
    }

    includes(ASn: AS): boolean {
        return ASn.numbers.every(i => this.numbers.includes(i));
    }

    isASset() {
        return this._isSet;
    }

    getValue(): number | number[] {
        return this.numbers.length > 1 ? this.numbers : this.numbers[0];
    }

    toString() {
        const list = this.numbers.map(i => `AS${i}`);
        const last = list.pop();

        return list.length === 0 ? `${last}` : `${list.map(i => `${i}, `).join("")}and ${last}`;
    }

    toJSON() {
        return this.numbers;
    }
}
