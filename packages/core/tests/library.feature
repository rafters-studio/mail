Feature: A developer reads and writes mail with the library

  @criterion-1
  Scenario: A developer reads a message
    Given the reading fixtures a4-trace, m2-two-subjects, a1.3-groups and a2-3-reply, and the six writer goldens
    When the developer reads each with readMessage and decodes its parts
    Then its fields are given in the order written, its addresses, identifiers and date are read as RFC 5322 defines them, and every part is where the recorded output of Python email places it, with the same type, bytes and decoded text

  @criterion-5
  Scenario: A developer reads a malformed message
    Given the malformed reading fixtures, and a message nested 5,000 deep
    When the developer reads each with readMessage
    Then no read throws, what could be read is given, and each thing that could not is reported as a problem

  @criterion-7
  Scenario: A developer writes a message and every reader reads it back
    Given a mail made with createMail for rafters.studio
    When the developer writes a message with a non-ASCII sender, a text and an HTML part, and two attachments, one with a long non-ASCII filename, and then writes it again
    Then each reader reads the sender, the subject, both parts and both attachments exactly as written, and a Message-ID at rafters.studio that the second message does not share

  @criterion-9
  Scenario: A developer replies to a message
    Given the parents a2-1 and a2-2 of RFC 5322 A.2, the second with a Reply-To that names two people
    When a developer replies to each with replyTo
    Then each reader shows the reply going to the Reply-To where there is one and to the From otherwise, under "Re:" and the parent's subject, with the In-Reply-To and References that RFC 5322 A.2 shows, and the parent's words quoted under a line naming who wrote them and when

  @criterion-11
  Scenario: A reply to all copies everyone once, and a plain reply copies nobody
    Given a parent with several recipients, one of them named twice and one of them the person replying
    When that person replies to all with replyTo, and then to the sender alone
    Then the first goes to the sender and copies every other recipient once, and never the person replying, and the second goes to the sender alone

  @criterion-12
  Scenario: A blind copy is reached and never shown
    Given a mail made with createMail for rafters.studio
    When the developer writes a message with a To, a Cc and a blind copy
    Then the envelope names every recipient, the blind copy included, while the message names the blind copy nowhere, and no reader finds it in To or Cc

  @criterion-13
  Scenario: A person's document arrives as the same words in HTML and in text
    Given the plain, link, rich and right-to-left writer cases
    When the developer writes each with compose
    Then each reader shows the same words in the HTML part and the text part, right-to-left text and a non-ASCII subject kept

  @criterion-15
  Scenario: A forward shows the original in full
    Given the parent a2-1 with an attachment
    When a developer forwards it with forward, attaching the original, and then without attaching it
    Then each reader shows the original's header block and words unquoted, and reads its attachment, and the original is attached byte for byte to the first message and not to the second, and both go to everyone the developer named

  @criterion-17
  Scenario: A developer makes masked addresses
    Given the domain rafters.studio with masking on
    When the developer makes an address in each style with createMasker
    Then each address is given in its shown form and its canonical form, switched on, with its label
