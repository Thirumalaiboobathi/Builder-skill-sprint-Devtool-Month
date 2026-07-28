export type Bookmark = {
  userId: string;
  bookmarkId: string;
  url: string;
  title: string;
  tag: string;
  createdAt: string;
};

export type NewBookmark = {
  url: string;
  title: string;
  tag: string;
};
