export type MailboxAddress = {
  project_id: string;
  recipient_id: string;
  recipient_revision: string;
};

export type TeammateMessageSource = {
  sender_id: string;
  sender_revision: string;
  task_id: string;
  run_id: string;
};

export type TeammateMessage = MailboxAddress &
  TeammateMessageSource & {
    id: string;
    created_at: string;
  };

export type TeammateMessageReview = MailboxAddress &
  TeammateMessageSource & {
    id?: string;
    preview_digest: string;
    excerpt: string;
    truncated: boolean;
  };
