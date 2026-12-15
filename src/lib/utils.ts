import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Joins class names and resolves conflicting Tailwind utilities (the shadcn-svelte helper).
 * @param inputs class names, arrays or conditional objects
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/** Removes the `child` snippet prop from a bits-ui props type. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type WithoutChild<T> = T extends { child?: any } ? Omit<T, 'child'> : T;
/** Removes the `children` snippet prop from a bits-ui props type. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type WithoutChildren<T> = T extends { children?: any } ? Omit<T, 'children'> : T;
/** Removes both snippet props from a bits-ui props type. */
export type WithoutChildrenOrChild<T> = WithoutChildren<WithoutChild<T>>;
/** Adds a bindable element reference to a props type. */
export type WithElementRef<T, U extends HTMLElement = HTMLElement> = T & { ref?: U | null };
