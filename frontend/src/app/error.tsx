"use client";

import Link from "next/link";

import { Container } from "@/components/Container";
import { Logo } from "@/components/logo";
import { buttonClass } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

// The page shown when rendering fails below the root layout. Like the 404 page it has the
// colour stacked logo; it says nothing about the error, which the server logs.
export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <Container as="main" size="marketing" className="flex flex-1 flex-col items-center gap-8 py-12">
      <Logo variant="stacked" />
      <Card className="w-full max-w-[400px] space-y-4 p-6 text-center">
        <h1 className="text-2xl font-semibold">Something went wrong</h1>
        <p className="text-text-muted">This page could not be shown. Try again, or go back to the start page.</p>
        <button type="button" onClick={reset} className={buttonClass({ variant: "primary", full: true })}>
          Try again
        </button>
        <Link href="/" className={buttonClass({ variant: "outline", full: true })}>
          Go to the start page
        </Link>
      </Card>
    </Container>
  );
}
