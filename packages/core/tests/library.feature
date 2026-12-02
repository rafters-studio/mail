Feature: A developer reads and writes mail with the library

  @criterion-1
  Scenario: A developer reads a message's header fields
    Given the reading fixtures a4-trace, a3-resent and m2-two-subjects, as bytes
    When the developer reads each with readMessage
    Then each message's fields are given in the order written, a repeated field is kept and reported, and a folded field is read as one line

  @criterion-2
  Scenario: A developer reads a message's addresses
    Given the reading fixtures with mailboxes, groups, obsolete forms and comments
    When the developer reads each with readMessage
    Then each address is read as RFC 5322 defines it, and an address that cannot be read is null with a problem naming its field

  @criterion-3
  Scenario: A developer reads a message's identifiers
    Given the reading fixtures with Message-ID, In-Reply-To and References
    When the developer reads each with readMessage
    Then each identifier is given without angle brackets, and one that cannot be read is null with a problem naming its field

  @criterion-4
  Scenario: A developer reads a message's date
    Given the reading fixtures with current, obsolete and impossible dates
    When the developer reads each with readMessage
    Then a real date is given as its instant, and a date that is not real has no instant and a problem saying why

  @criterion-5
  Scenario: A developer reads a malformed message
    Given the malformed reading fixtures
    When the developer reads each with readMessage
    Then no read throws, what could be read is given, and each thing that could not is reported as a problem

  @criterion-6
  Scenario: A developer reads a message's parts
    Given the six writer goldens and a message nested 5,000 deep
    When the developer reads each with readMessage and decodes its parts
    Then every part is where the recorded output of Python email places it, with the same type, bytes and decoded text, and the deep message is read without throwing

  @criterion-7
  Scenario: A developer writes a message and every reader reads it back
    Given a mail made with createMail for rafters.studio
    When the developer writes a message with a non-ASCII sender, a text and an HTML part, and an attachment with a long non-ASCII filename
    Then each reader reads the sender, the subject, both parts and the attachment exactly as written

  @criterion-8
  Scenario: Every written message has its own Message-ID
    Given a mail made with createMail for rafters.studio
    When the developer writes ten thousand messages
    Then the ten thousand Message-IDs are all different, each ends in "@rafters.studio", and each reader reads the first as compose returned it

  @criterion-9
  Scenario: A reply threads under its parent
    Given the parents a2-1 and a2-2 of RFC 5322 A.2
    When a developer replies to each with replyTo
    Then each reader reads the In-Reply-To and References that RFC 5322 A.2 shows for that reply

  @criterion-10
  Scenario: A reply goes to the person who should get it
    Given a parent with a Reply-To and a parent without one
    When a developer replies to each with replyTo
    Then the reply goes to the Reply-To where there is one and to the From otherwise, under "Re:" and the parent's subject

  @criterion-11
  Scenario: A reply to all copies everyone once
    Given a parent with several recipients, one of them named twice and one of them the person replying
    When that person replies to all with replyTo
    Then the reply goes to the sender and copies every other recipient once, and never the person replying

  @criterion-12
  Scenario: A blind copy is never revealed
    Given a mail made with createMail for rafters.studio
    When the developer writes a message with a blind copy
    Then the message names the blind copy nowhere, and no reader finds it in To or Cc

  @criterion-13
  Scenario: A person's document arrives as the same words in HTML and in text
    Given the plain, link, rich and right-to-left writer cases
    When the developer writes each with compose
    Then each reader shows the same words in the HTML part and the text part, right-to-left text and a non-ASCII subject kept

  @criterion-14
  Scenario: A reply quotes its parent
    Given the parent a2-1
    When a developer replies to it with replyTo
    Then each reader shows the parent's words quoted under a line naming who wrote them and when

  @criterion-15
  Scenario: A forward shows the original in full
    Given the parent a2-1 with an attachment
    When a developer forwards it with forward, attaching the original
    Then each reader shows the original's header block and words unquoted, and reads its attachment, and the written message holds the original attached byte for byte

  @criterion-17
  Scenario: A developer makes masked addresses
    Given the domain rafters.studio with masking on
    When the developer makes an address in each style with createMasker
    Then each address is given in its shown form and its canonical form, switched on, with its label

  @criterion-18
  Scenario: A written message carries the envelope to send it to
    Given a mail made with createMail for rafters.studio
    When the developer writes a message with a To, a Cc and a blind copy
    Then the envelope names every recipient, the blind copy included, and the bytes do not name the blind copy
