/** Text people wrote, as it is, with its web addresses as links. */
export function LinkedText({ text }: { text: string }) {
  // Splitting on a group keeps what matched, so every second part is an address.
  return text.split(/(https?:\/\/[^\s<>]*[^\s<>.,;:!?)'"\]])/).map((part, index) =>
    index % 2 === 1 ? (
      <a key={index} className="link" href={part}>
        {part}
      </a>
    ) : (
      part
    ),
  );
}
