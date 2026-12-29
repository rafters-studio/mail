Feature: Mail is received and sent

  @criterion-2
  Scenario: Mail sent to a person's address is received and kept once
    Given the receiving Worker with the seed directory
    When Cloudflare Email Routing hands it a message for a person's address, twice, and one with an empty envelope sender
    Then the person's mailbox holds each message once, and nothing is rejected

  @criterion-3
  Scenario: Mail with garbage in its header is still received
    Given the receiving Worker with the seed directory
    When Cloudflare Email Routing hands it a message whose header cannot be read, for a person's address
    Then the message is kept for that mailbox

  @criterion-4
  Scenario: Mail to a switched-off masked address is accepted and dropped
    Given the receiving Worker, and a masked address a person has switched off
    When Cloudflare Email Routing hands it a message for that address
    Then the message is accepted and nothing is kept

  @criterion-5
  Scenario: Mail for no one is refused
    Given the receiving Worker with the seed directory, where the domain has no catch-all
    When Cloudflare Email Routing hands it a message for an address the directory does not hold
    Then the Worker refuses it with "No such user here", and nothing is kept

  @criterion-6
  Scenario: An operator writing the directory by SQL cannot break its rules
    Given the receiving migration applied
    When the operator inserts a domain with no postmaster, and an address with a shown form and no label
    Then both inserts are refused

  @criterion-11
  Scenario: Receiving announces new mail to the mailbox it accepted for
    Given the receiving Worker with the mailbox object bound
    When the provider hands it a message accepted for a mailbox
    Then that mailbox is told
