"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Loader2, Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";

const SEARCH_DEBOUNCE_MS = 400;

export function NotesSearch() {
	const router = useRouter();
	const pathname = usePathname();
	const searchParams = useSearchParams();
	const currentQuery = searchParams.get("q") ?? "";
	const [value, setValue] = useState(currentQuery);
	const [isPending, startTransition] = useTransition();
	const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(
		() => () => {
			if (timeoutRef.current) clearTimeout(timeoutRef.current);
		},
		[],
	);

	const pushQuery = (next: string) => {
		const params = new URLSearchParams(searchParams.toString());
		const trimmed = next.trim();

		if (trimmed) {
			params.set("q", trimmed);
		} else {
			params.delete("q");
		}

		if ((params.get("q") ?? "") === currentQuery) {
			return;
		}

		startTransition(() => {
			router.replace(params.toString() ? `${pathname}?${params}` : pathname);
		});
	};

	const scheduleQuery = (next: string) => {
		setValue(next);
		if (timeoutRef.current) clearTimeout(timeoutRef.current);
		timeoutRef.current = setTimeout(() => pushQuery(next), SEARCH_DEBOUNCE_MS);
	};

	const clearQuery = () => {
		if (timeoutRef.current) clearTimeout(timeoutRef.current);
		setValue("");
		pushQuery("");
	};

	return (
		<form
			role="search"
			className="relative w-full sm:max-w-md"
			onSubmit={event => {
				event.preventDefault();
				if (timeoutRef.current) clearTimeout(timeoutRef.current);
				pushQuery(value);
			}}>
			<label htmlFor="notes-search" className="sr-only">
				Search notes
			</label>
			{isPending ? (
				<Loader2 className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 animate-spin text-muted-foreground" />
			) : (
				<Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
			)}
			<Input
				id="notes-search"
				type="text"
				enterKeyHint="search"
				autoComplete="off"
				value={value}
				maxLength={200}
				placeholder='Search notes, e.g. sick or "call back"'
				className="pr-8 pl-8"
				onChange={event => scheduleQuery(event.target.value)}
			/>
			{value ? (
				<button
					type="button"
					aria-label="Clear search"
					className="absolute top-1/2 right-2 -translate-y-1/2 rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
					onClick={clearQuery}>
					<X className="size-4" />
				</button>
			) : null}
		</form>
	);
}
