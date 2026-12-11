ALTER TABLE "orders" ADD COLUMN "budget" bigint;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "exchange_urls" jsonb DEFAULT '[]'::jsonb NOT NULL;