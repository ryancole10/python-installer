CREATE TABLE IF NOT EXISTS `goal` (
  `thread_id` text PRIMARY KEY,
  `goal_id` text NOT NULL,
  `objective` text NOT NULL,
  `status` text NOT NULL,
  `token_budget` integer,
  `tokens_used` integer NOT NULL DEFAULT 0,
  `time_used_seconds` integer NOT NULL DEFAULT 0,
  `iteration_count` integer NOT NULL DEFAULT 0,
  `time_created` integer NOT NULL,
  `time_updated` integer NOT NULL,
  FOREIGN KEY (`thread_id`) REFERENCES `session`(`id`) ON UPDATE NO ACTION ON DELETE CASCADE
);
