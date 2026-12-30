Feature: Mail is received and sent

  @criterion-2
  Scenario: Mail sent to a person's address is received and kept once
    Given the receiving Worker with the seed directory
    When Cloudflare Email Routing hands it a message for a person's address, twice, one with an empty envelope sender, one whose header cannot be read, and one that the directory and then storage fail to take until the fourth time
    Then the person's mailbox holds each message once, byte for byte, and nothing is rejected

  @criterion-4
  Scenario: Mail to a switched-off masked address is accepted and dropped
    Given the receiving Worker, and a masked address a person has switched off
    When Cloudflare Email Routing hands it a message for that address
    Then the message is accepted and nothing is kept

  @criterion-5
  Scenario: Mail for an address nobody has goes to the domain's catch-all, or is refused
    Given the receiving Worker with the seed directory, where one domain has a catch-all and another has none
    When Cloudflare Email Routing hands it a message for an address the directory does not hold, at each
    Then the catch-all's mailbox holds the first, and the second is refused with "No such user here" and not kept

  @criterion-6
  Scenario: An operator writing the directory by SQL cannot break its rules
    Given the receiving migration applied
    When the operator inserts a domain with no postmaster, and an address with a shown form and no label
    Then both inserts are refused
