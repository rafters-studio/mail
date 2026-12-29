Feature: Mail is stored per mailbox

  @criterion-1
  Scenario: A message received for two mailboxes is two copies, and no key or row names who sent it
    Given the receiving Worker and the mailbox object with a secret bound
    When a message with a known sender, recipient and Message-ID is received for two mailboxes, and each mailbox pulls it
    Then each mailbox holds its own copy under its own key, the hashes in the two keys differ, and no key or row names the sender, the recipient or the Message-ID

  @criterion-2
  Scenario: The same message sent twice is kept once
    Given a person logged in to the submission session, with a secret bound
    When their mail app sends the same message in two connections
    Then nothing is sent a second time, and their Sent holds one copy

  @criterion-3
  Scenario: A later bounce reaches the person
    Given a message a person sent, and the sending Worker with a secret bound
    When the provider reports it bounced
    Then a notice arrives in that person's mailbox

  @criterion-4
  Scenario: With no secret, mail fails loudly and keeps nothing
    Given a receiving Worker whose secret is unset
    When a message arrives
    Then the Worker fails with an error naming BLOB_SECRET, and nothing is kept
