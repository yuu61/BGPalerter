import type {NonEmptyArray} from "./types";

export class Path {
    declare value: AS[];

    constructor(listAS: AS[]) {
        this.value = listAS;
    }

    getFirst(): AS | null {
        return this.value[0] ?? null;
    }

    getLast(): AS | null {
        return this.value[this.value.length - 1] ?? null;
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
        for (let i = 0; i < arr.length; i++) {
            if (seen.has(arr[i]) && arr[i] !== arr[i - 1]) {
                return true;
            }
            seen.add(arr[i]);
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

        const asn = of.numbers[0];
        const i = path.indexOf(asn);

        if (i >= 0) {
            const left = path?.[i - 1];
            const right = path?.[i + 1];

            return [left ? new AS(left) : null, right ? new AS(right) : null];
        } else {
            return [null, null];
        }
    }

    includes(asn: AS): boolean {
        return this.value.some(i => i.includes(asn));
    }
}

export class AS {
    static _instances: Record<string, AS> = {};

    declare numbers: NonEmptyArray<number>; // Otherwise it is not valid, and the constructor throws
    declare ASset: boolean;
    declare _valid: boolean | null;

    constructor(numbers: number | string | (number | string)[]) {
        this.numbers = null!; // It is always set, otherwise the constructor throws
        this.ASset = false;
        this._valid = null;

        if (["string", "number"].includes(typeof numbers)) {
            this.numbers = [numbers as number];
        } else if (Array.isArray(numbers) && numbers.length) {
            if (numbers.length > 1) {
                this.ASset = true;
            }
            this.numbers = numbers as NonEmptyArray<number>;
        }

        if (this.isValid()) {
            this.numbers = this.numbers.map(i => parseInt(i as unknown as string)) as NonEmptyArray<number>;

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
                this.numbers &&
                this.numbers.length > 0 &&
                this.numbers.every(asn => {
                    try {
                        const intAsn = parseInt(asn as unknown as string);
                        // biome-ignore lint/suspicious/noDoubleEquals: asn can be a string, and it must be compared as a number
                        if (intAsn != asn) {
                            return false;
                        }
                        asn = intAsn;
                    } catch {
                        return false;
                    }

                    return asn >= 0 && asn <= 4294967295;
                }) &&
                [...new Set(this.numbers.map(i => parseInt(i as unknown as string)))].length === this.numbers.length;
        }

        return this._valid;
    }

    includes(ASn: AS): boolean {
        return ASn.numbers.every(i => this.numbers.includes(i));
    }

    isASset() {
        return this.ASset;
    }

    getValue(): number | number[] {
        return this.numbers.length > 1 ? this.numbers : this.numbers[0];
    }

    toString() {
        const list = this.numbers.map(i => "AS" + i);

        return (
            list.length === 1
                ? list
                : list
                      .slice(0, list.length - 1)
                      .map(i => [i, ", "])
                      .concat(["and ", list[list.length - 1]!])
                      .flat()
        ).join("");
    }

    toJSON() {
        return this.numbers;
    }
}
