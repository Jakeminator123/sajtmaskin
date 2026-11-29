export function SourceLink({ path }: { path: string }) {
  const url =
    "https://github.com/Jakeminator123/sajtmaskin/blob/preview/" +
    path.split("/").map(encodeURIComponent).join("/");
  return (
    <a href={url} target="_blank" rel="noreferrer">
      <code>{path}</code>
    </a>
  );
}
