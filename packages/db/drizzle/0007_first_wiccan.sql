CREATE TABLE "publisher_catalog" (
	"domain" text PRIMARY KEY NOT NULL,
	"accepts_paid" boolean DEFAULT false NOT NULL,
	"paid_price_minor" bigint,
	"currency" "currency" DEFAULT 'INR' NOT NULL,
	"accepts_exchange" boolean DEFAULT false NOT NULL,
	"exchange_want_url" text,
	"accepts_free" boolean DEFAULT false NOT NULL,
	"turnaround_days" integer,
	"notes" text,
	"opted_in_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "pitch_topics" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "sample_urls" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "accepted_topic" text;